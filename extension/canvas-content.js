const panelTheme = matchMedia("(prefers-color-scheme: dark)");
const canvasVerificationTimeoutMs = 10000;
const canvasListeners = new AbortController();
const canvasListenerOptions = { signal: canvasListeners.signal };
let currentPanel;

function currentOverviewPath() {
  const route = canvasRoute(canvasUrl(location.href));
  return route?.moduleItem ? undefined : route?.path;
}

function isCurrentCanvasPanel(request) {
  return currentPanel === request && currentOverviewPath() === request.path;
}

function closeCanvasPanel() {
  if (!currentPanel) return;
  currentPanel.controller.abort();
  currentPanel.host?.remove();
  currentPanel = undefined;
}

function stopCanvasContent() {
  canvasListeners.abort();
  closeCanvasPanel();
}

function canvasRuntimeAvailable() {
  if (canvasListeners.signal.aborted) return false;
  if (chrome.runtime?.id) return true;
  stopCanvasContent();
  return false;
}

function handleCanvasRuntimeError(error) {
  if (error?.message === "Extension context invalidated.") {
    stopCanvasContent();
    return true;
  }
  return !canvasRuntimeAvailable();
}

function renderCanvasResults(request, status, result = request.comparison?.result ?? request.result) {
  const { panel, target } = request;
  const materials = Array.isArray(result?.links) ? result.links : [];
  const links = [];
  for (const material of materials) {
    const path = materialPath(material, target.courseId);
    if (!path || typeof material.label !== "string" || !material.label.trim()) continue;
    links.push({
      href: new URL(path, target.origin).href,
      label: material.label,
      reason: typeof material.reason === "string" ? material.reason : "",
    });
  }
  const invalidResults = result && (!Array.isArray(result.links) || links.length !== materials.length);
  const errorMessage = status || (invalidResults ? "Some materials could not be displayed. Try refreshing the results." : "");
  const state = errorMessage ? "error" : links.length ? "results" : "empty";
  const coverageMessage = result?.coverage === "limited"
    ? "Some materials may be missing or ranked using their titles and module context." : "";
  const scannedAt = request.result?.scannedAt;
  panel.render(state, {
    links,
    status: errorMessage || coverageMessage || (links.length ? "" : "No related materials could be found."),
    scannedAt: Number.isSafeInteger(scannedAt) && scannedAt > 0 && scannedAt <= 8640000000000000 ? scannedAt : undefined,
    canRefresh: true,
    canClear: Boolean(request.result),
    canCompare: true,
    comparison: request.comparison?.report,
    refreshLabel: errorMessage ? "Retry materials scan" : "Refresh materials",
  });
}

async function sendCanvasMessage(message) {
  if (!canvasRuntimeAvailable()) return;
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    if (!handleCanvasRuntimeError(error)) throw error;
  }
}

async function messageResultsCache(target, action, details = {}) {
  const response = await sendCanvasMessage({ type: "canvas-results", action, target, ...details });
  if (!response?.ok) throw new Error("Results cache operation failed.");
  return response.result;
}

function selectSemanticSections(texts) {
  const groups = [...texts.values()].map((sections) => sections.filter(({ text }) => text.trim())).filter(({ length }) => length);
  let remaining = maxSemanticSections;
  const selected = groups.flatMap((sections, index) => {
    const count = Math.min(sections.length, Math.floor(remaining / (groups.length - index)));
    remaining -= count;
    return Array.from({ length: count }, (_, slot) => sections[count === 1
      ? Math.floor(sections.length / 2) : Math.round(slot * (sections.length - 1) / (count - 1))]);
  });
  return { selected, total: groups.reduce((count, { length }) => count + length, 0) };
}

async function compareCanvasRankings(request, target, overview, claim, ranked, candidates, texts, lectureCoverage, scanStarted) {
  const { signal } = request.controller;
  const { selected, total } = selectSemanticSections(texts);
  const instructions = extractCanvasHtmlText(overview.description).segments[0]?.text ?? "";
  const query = `${overview.title}\n${instructions}`.slice(0, maxSemanticText).trim();
  if (!query || !selected.length) return "A model comparison needs extractable course text.";

  const baselineMs = performance.now() - scanStarted;
  let comparison;
  try {
    comparison = await messageResultsCache(target, "score-semantic", {
      scanToken: claim.token, query, sections: selected.map(({ text }) => text.slice(0, maxSemanticText)),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return "The local model did not finish. Showing the current search.";
  }
  signal.throwIfAborted();
  if (comparison?.timedOut) return "The local model reached its time limit. Showing the current search.";
  const semantic = new Map(selected.map((section, index) => [section, comparison.scores[index]]));
  const hybridLinks = rankCanvasMaterials(overview, candidates, texts, lectureCoverage, semantic);
  const hybridMs = performance.now() - scanStarted;
  await requireCanvasScanUser(target, signal);
  signal.throwIfAborted();
  request.comparison = {
    result: { ...ranked, links: hybridLinks },
    report: {
      baseline: ranked.links.slice(0, 3), hybrid: hybridLinks.slice(0, 3),
      baselineMs, hybridMs, selected: selected.length, total,
    },
  };
  return undefined;
}

async function openOrDiscoverMaterials(request, target, overview, action, scanStarted) {
  const { signal } = request.controller;
  const comparing = action === "compare";
  let claim = await messageResultsCache(target, comparing ? "refresh" : action);
  while (claim.busy && !claim.result) {
    await waitForCanvas(750, signal);
    claim = await messageResultsCache(target, comparing ? "refresh" : "open");
  }
  request.result = claim.result;
  if (!claim.token) {
    signal.throwIfAborted();
    if (isCurrentCanvasPanel(request)) {
      renderCanvasResults(request, claim.busy ? "A materials scan is already running in another tab." : undefined);
    }
    return;
  }

  let committed = false;
  try {
    signal.throwIfAborted();
    const { result, incomplete, candidates } = await discoverCanvasMaterials(target, overview, signal);
    await requireCanvasScanUser(target, signal);
    signal.throwIfAborted();
    if (!isCurrentCanvasPanel(request)) return;

    if (incomplete) {
      const status = request.result ? "Discovery was interrupted. Showing the previous scan."
        : "Discovery was interrupted. Some materials may be missing.";
      request.partial = request.result ? undefined : { result, status };
      renderCanvasResults(request, status, request.result ?? result);
      return;
    }
    const { texts, lectureCoverage, limited, interrupted } = await extractCanvasMaterials(target, candidates, claim.token, signal);
    const ranked = {
      ...result,
      links: rankCanvasMaterials(overview, candidates, texts, lectureCoverage),
      scannedAt: Date.now(),
      coverage: limited ? "limited" : result.coverage,
      rankingVersion: canvasRankingVersion,
    };
    await requireCanvasScanUser(target, signal);
    signal.throwIfAborted();
    if (!isCurrentCanvasPanel(request)) return;
    if (interrupted) {
      const status = request.result ? "Text extraction was interrupted. Showing the previous scan."
        : "Text extraction was interrupted. Some materials were ranked using titles and module context.";
      request.partial = request.result ? undefined : { result: ranked, status };
      renderCanvasResults(request, status, request.result ?? ranked);
      return;
    }
    const comparisonStatus = comparing
      ? await compareCanvasRankings(request, target, overview, claim, ranked, candidates, texts, lectureCoverage, scanStarted)
      : undefined;
    request.result = await messageResultsCache(target, "commit", { token: claim.token, result: ranked });
    committed = true;
    if (isCurrentCanvasPanel(request)) renderCanvasResults(request, comparisonStatus);
  } finally {
    if (!committed) await messageResultsCache(target, "release", { token: claim.token }).catch(() => {});
  }
}

async function runCanvasResults(request, action) {
  if (!request || !isCurrentCanvasPanel(request) || request.busy || !canvasRuntimeAvailable()) return;
  request.busy = true;
  const scanStarted = action === "compare" ? performance.now() : undefined;
  request.controller = new AbortController();
  let timeout = setTimeout(() => request.controller.abort(), canvasVerificationTimeoutMs);
  let verified = false;
  try {
    request.panel.render("loading");
    const { target, overview } = await verifyCanvasOverview(location.href, request.controller.signal);
    clearTimeout(timeout);
    if (!isCurrentCanvasPanel(request)) return;
    if (request.target && request.target.userId !== target.userId) {
      throw new CanvasVerificationError("Your Canvas account changed. Reopen the assignment or quiz.");
    }
    if (request.target && (request.target.targetType !== target.targetType || request.target.targetId !== target.targetId)) {
      throw new CanvasVerificationError("This Canvas overview changed. Reopen the assignment or quiz.");
    }
    request.target = target;
    verified = true;

    if (action !== "check") {
      request.partial = undefined;
      request.comparison = undefined;
    }
    if (action === "clear") {
      await messageResultsCache(target, "clear");
      if (!isCurrentCanvasPanel(request)) return;
      request.result = undefined;
      request.panel.render("empty", { status: "Saved results for this course were cleared.", canRefresh: true });
    } else if (action === "check") {
      renderCanvasResults(request, request.partial?.status, request.partial?.result);
    } else {
      timeout = setTimeout(() => request.controller.abort(), canvasDiscoveryTimeoutMs);
      await openOrDiscoverMaterials(request, target, overview, action, scanStarted);
    }
  } catch (error) {
    if (!isCurrentCanvasPanel(request)) return;
    if (handleCanvasRuntimeError(error)) return;
    if (verified && !(error instanceof CanvasVerificationError)) {
      const message = action === "clear" ? "Could not clear the saved course results."
        : request.result ? "Refresh failed. Showing the previous scan." : "Could not finish discovering course materials.";
      renderCanvasResults(request, message);
    } else {
      request.result = undefined;
      request.partial = undefined;
      request.comparison = undefined;
      const status = error instanceof CanvasVerificationError ? error.message : canvasAccessMessage;
      request.panel.render("error", { status });
    }
  } finally {
    clearTimeout(timeout);
    request.busy = false;
    if (request.recheckOnFinish) {
      request.recheckOnFinish = false;
      if (request.result || request.partial) void runCanvasResults(request, "check");
    }
  }
}

async function mountCanvasPanel(request) {
  const stylesheetUrl = chrome.runtime.getURL("styles.css");
  const styleResponse = await fetch(stylesheetUrl, { signal: request.controller.signal });
  if (!styleResponse.ok) throw new Error("AssignmentPath stylesheet could not be loaded.");
  const stylesheet = new CSSStyleSheet();
  stylesheet.replaceSync(await styleResponse.text());

  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  if (!isCurrentCanvasPanel(request)) return;

  const content = document.querySelector("#content-wrapper > #content");
  if (!content) {
    closeCanvasPanel();
    return;
  }

  const host = document.createElement("aside");
  host.id = "assignmentpath-panel";
  host.setAttribute("aria-label", "AssignmentPath materials");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [stylesheet];
  const panel = createMaterialsPanel((path) => new URL(path, stylesheetUrl).href);
  panel.setTheme(panelTheme.matches ? "dark" : "light");
  shadow.append(panel.element);
  shadow.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && currentPanel === request) closeCanvasPanel();
  });

  request.host = host;
  request.panel = panel;
  content.after(host);
  for (const [button, action] of [[panel.refresh, "refresh"], [panel.clear, "clear"], [panel.compare, "compare"]]) {
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      panel.heading.focus({ preventScroll: true });
      void runCanvasResults(request, action);
    });
  }
  void runCanvasResults(request, "open");
  panel.heading.focus({ preventScroll: true });
}

function openCanvasPanel(path) {
  if (!path || currentOverviewPath() !== path || !canvasRuntimeAvailable()) return false;
  if (currentPanel?.path === path) return true;

  closeCanvasPanel();
  const request = { path, controller: new AbortController() };
  currentPanel = request;
  mountCanvasPanel(request).catch((error) => {
    if (currentPanel !== request || handleCanvasRuntimeError(error)) return;
    closeCanvasPanel();
    console.warn("AssignmentPath could not open the panel.", error);
  });
  return true;
}

document.addEventListener("click", (event) => {
  if (!event.isTrusted || event.defaultPrevented || event.button !== 0
    || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
  if (!anchor?.hasAttribute("href") || anchor.hasAttribute("download")) return;
  const target = anchor.getAttribute("target") ?? document.querySelector("base[target]")?.target;
  if (target && !["_self", "_parent", "_top"].includes(target.toLowerCase())) return;

  const destination = canvasUrl(anchor.href);
  if (destination?.origin !== location.origin || !canvasRoute(destination)) return;
  sendCanvasMessage({ type: "canvas-click", destination: destination.href }).catch(() => {});
}, { capture: true, signal: canvasListeners.signal });

navigation.addEventListener("currententrychange", () => {
  if (currentPanel && currentOverviewPath() !== currentPanel.path) closeCanvasPanel();
}, canvasListenerOptions);
window.addEventListener("pagehide", closeCanvasPanel, canvasListenerOptions);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !currentPanel || !canvasRuntimeAvailable()) return;
  if (currentPanel.busy) {
    currentPanel.recheckOnFinish = true;
  } else if (currentPanel.result || currentPanel.partial) {
    void runCanvasResults(currentPanel, "check");
  }
}, canvasListenerOptions);
panelTheme.addEventListener("change", () => {
  if (currentPanel && canvasRuntimeAvailable()) currentPanel.panel?.setTheme(panelTheme.matches ? "dark" : "light");
}, canvasListenerOptions);

if (canvasRuntimeAvailable()) {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id === chrome.runtime?.id && message?.type === "canvas-overview-open") {
      respond(openCanvasPanel(message.path));
    }
  });
  if (currentOverviewPath()) {
    sendCanvasMessage({ type: "canvas-overview-ready" }).then(openCanvasPanel).catch(() => {});
  }
}
