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

function summarizeCanvasScan(fileOutcomes = new Map(), lectureCoverage = new Map()) {
  const files = Object.fromEntries(materialScanOutcomes.map((outcome) => [outcome, 0]));
  for (const outcome of fileOutcomes.values()) files[outcome] += 1;
  const pageCounts = () => ({ checked: 0, noText: 0, skipped: 0, hidden: 0, sampledOut: 0, timedOut: 0 });
  const pdf = pageCounts();
  const slides = pageCounts();
  for (const { inspected, total, hidden = 0, noText, unit, timedOut } of lectureCoverage.values()) {
    const counts = unit === "PDF page" ? pdf : slides;
    const skipped = Math.max(0, total - inspected);
    const sampledOut = Math.min(skipped, Math.max(0, total - maxLectureLocations));
    counts.checked += inspected - hidden;
    counts.noText += noText.length;
    counts.skipped += skipped;
    counts.sampledOut += sampledOut;
    if (timedOut) counts.timedOut += skipped - sampledOut;
    counts.hidden += hidden;
  }
  return { files, pdf, slides };
}

function canvasScanLines(scan) {
  const { files, pdf, slides } = scan;
  const total = Object.values(files).reduce((sum, count) => sum + count, 0);
  const fileLabels = { read: "read", deferred: "left for later", oversized: "over the size limit",
    unavailable: "unavailable", unsupported: "unsupported format", failed: "could not be read" };
  const outcomes = materialScanOutcomes.filter((key) => files[key]).map((key) => `${files[key]} ${fileLabels[key]}`);
  const lines = [total ? `${total} ${total === 1 ? "file" : "files"} considered. ${outcomes.join(", ")}.` : "No files considered."];
  for (const [label, { checked, noText, skipped, hidden, sampledOut, timedOut }] of [["PDF pages", pdf], ["Slides", slides]]) {
    if (!checked && !skipped && !hidden) continue;
    const reasons = [];
    if (sampledOut) reasons.push(`${sampledOut} outside the sample`);
    if (timedOut) reasons.push(`${timedOut} due to the time limit`);
    const skippedDetail = reasons.length ? ` (${reasons.join(", ")})` : "";
    lines.push(`${label} · ${checked} inspected, ${noText} with no extractable text, ${skipped} skipped${skippedDetail}${hidden ? `, ${hidden} hidden` : ""}.`);
  }
  if (scan.modulesUnavailable) lines.push("Some Modules listings were unavailable.");
  if (scan.filesUnavailable) lines.push("Canvas did not provide a course Files listing.");
  if (scan.discoveryLimited) lines.push("More course materials may exist outside the initial search.");
  if (scan.state === "more") lines.push("More course files are available to check.");
  if (scan.state === "end") lines.push("Reached the end of the course Files listing.");
  if (scan.state === "limit") lines.push("Reached this search’s limit. More course files may exist.");
  return lines;
}

function renderCanvasResults(request, status, result = request.comparison?.result ?? request.result, searching = "") {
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
  const scanGroups = [];
  if (result?.scan) scanGroups.push({ label: "Initial scan", lines: canvasScanLines(result.scan) });
  else if (request.result) scanGroups.push({ label: "Initial scan", lines: ["Refresh materials to see details for the initial scan."] });
  if (result?.widerScan) scanGroups.push({ label: "Latest wider search", lines: canvasScanLines(result.widerScan) });
  if (request.scanAttempt) scanGroups.push({ label: "Interrupted scan", lines: canvasScanLines(request.scanAttempt) });
  panel.render(state, {
    links,
    status: errorMessage || coverageMessage || (links.length ? "" : "No related materials could be found."),
    scannedAt: Number.isSafeInteger(scannedAt) && scannedAt > 0 && scannedAt <= 8640000000000000 ? scannedAt : undefined,
    canRefresh: true,
    canClear: Boolean(request.result),
    canCompare: true,
    canSearchMore: !request.widerProgress || widerCourseFilesStatus(request.widerProgress) === "more",
    searchLabel: request.widerProgress ? "Continue searching course files" : "Search more course files",
    searching,
    canCancelSearch: request.canCancelWider,
    scanGroups,
    searchFeedback: request.widerFeedback,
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
    const { result, incomplete, candidates = [], discovery, excludedFiles } = await discoverCanvasMaterials(target, overview, signal);
    await requireCanvasScanUser(target, signal);
    signal.throwIfAborted();
    if (!isCurrentCanvasPanel(request)) return;

    if (incomplete) {
      const status = request.result ? "Discovery was interrupted. Showing the previous scan."
        : "Discovery was interrupted. Some materials may be missing.";
      const scan = { ...summarizeCanvasScan(new Map(candidates.filter(({ type }) => type === "file")
        .map(({ id }) => [id, "deferred"]))), discoveryLimited: true, modulesUnavailable: discovery?.modulesUnavailable,
        filesUnavailable: discovery?.filesUnavailable };
      request.scanAttempt = scan;
      request.partial = request.result ? undefined : { result, status };
      renderCanvasResults(request, status, request.result ?? result);
      return;
    }
    const { texts, lectureCoverage, fileOutcomes, limited, interrupted } = await extractCanvasMaterials(target, candidates, claim.token, signal);
    const scan = { ...summarizeCanvasScan(fileOutcomes, lectureCoverage), discoveryLimited: discovery?.limited,
      modulesUnavailable: discovery?.modulesUnavailable, filesUnavailable: discovery?.filesUnavailable };
    const ranked = {
      ...result,
      links: rankCanvasMaterials(overview, candidates, texts, lectureCoverage),
      scannedAt: Date.now(),
      coverage: limited ? "limited" : result.coverage,
      rankingVersion: canvasRankingVersion,
      scan,
    };
    await requireCanvasScanUser(target, signal);
    signal.throwIfAborted();
    if (!isCurrentCanvasPanel(request)) return;
    if (interrupted) {
      const status = request.result ? "Text extraction was interrupted. Showing the previous scan."
        : "Text extraction was interrupted. Some materials were ranked using titles and module context.";
      if (request.result) request.scanAttempt = scan;
      request.partial = request.result ? undefined : { result: ranked, status };
      renderCanvasResults(request, status, request.result ?? ranked);
      return;
    }
    const comparisonStatus = comparing
      ? await compareCanvasRankings(request, target, overview, claim, ranked, candidates, texts, lectureCoverage, scanStarted)
      : undefined;
    if (comparing && request.result?.widerScan) {
      if (request.comparison) request.comparison.result = request.result;
    } else {
      request.result = await messageResultsCache(target, "commit", { token: claim.token, result: ranked });
      request.widerProgress = undefined;
      request.initialFiles = new Set(excludedFiles);
      for (const [id, outcome] of fileOutcomes ?? []) {
        if (outcome === "read") request.initialFiles.add(id);
      }
      committed = true;
    }
    if (isCurrentCanvasPanel(request)) renderCanvasResults(request, comparisonStatus);
  } finally {
    if (!committed) await messageResultsCache(target, "release", { token: claim.token }).catch(() => {});
  }
}

async function searchWiderCanvasMaterials(request, target, overview) {
  const { signal } = request.controller;
  const { token, result: previous, busy } = await messageResultsCache(target, "refresh");
  if (previous?.scannedAt !== request.result?.scannedAt) {
    request.widerProgress = undefined;
    request.initialFiles = undefined;
  }
  request.result = previous;
  if (!token) {
    signal.throwIfAborted();
    if (isCurrentCanvasPanel(request)) renderCanvasResults(request, busy ? "A materials scan is already running in another tab." : undefined);
    return;
  }

  let committed = false;
  try {
    signal.throwIfAborted();
    const links = previous?.links ?? request.partial?.result.links ?? [];
    const excluded = new Set(request.initialFiles);
    for (const { type, id } of links) {
      if (type === "file") excluded.add(id);
    }
    const { candidates, fileOutcomes, progress } = await discoverWiderCourseFiles(target, request.widerProgress, excluded, signal);
    const extraction = await extractCanvasMaterials(target, candidates, token, signal);
    for (const [id, outcome] of extraction.fileOutcomes) fileOutcomes.set(id, outcome);
    const scan = summarizeCanvasScan(fileOutcomes, extraction.lectureCoverage);
    if (extraction.interrupted) {
      request.scanAttempt = scan;
      throw new CanvasMaterialDownloadError(undefined, extraction.rateLimited);
    }

    const deferred = candidates.filter(({ id }) => fileOutcomes.get(id) === "deferred");
    progress.pending = [...deferred, ...progress.pending];
    const matches = rankCanvasMaterials(overview, candidates, extraction.texts, extraction.lectureCoverage);
    const added = matches.filter(({ id }) => !excluded.has(id));
    const { target: verified } = await verifyCanvasOverview(location.href, signal);
    requireSameCanvasTarget(target, verified);
    signal.throwIfAborted();
    if (!isCurrentCanvasPanel(request)) return;

    request.canCancelWider = false;
    renderCanvasResults(request, undefined, previous, "Saving the latest wider search…");
    const state = widerCourseFilesStatus(progress);
    const result = {
      ...previous, links: [...links, ...added], scannedAt: Date.now(), rankingVersion: canvasRankingVersion,
      coverage: previous?.coverage ?? "limited", widerScan: { ...scan, state },
    };
    request.result = await messageResultsCache(target, "commit", { token, result });
    committed = true;
    request.widerProgress = progress;
    request.partial = undefined;
    request.widerFeedback = added.length ? `${added.length} more ${added.length === 1 ? "match" : "matches"} found.` : "No new matches in this batch.";
    if (state === "end") request.widerFeedback += " Reached the end of the course Files listing.";
    if (state === "limit") request.widerFeedback += " Reached this search’s limit.";
    if (isCurrentCanvasPanel(request)) renderCanvasResults(request);
  } finally {
    if (!committed) await messageResultsCache(target, "release", { token }).catch(() => {});
  }
}

function cancelWiderCanvasSearch(request) {
  if (!request.canCancelWider) return;
  request.widerCanceled = true;
  request.controller.abort();
  request.panel.heading.focus({ preventScroll: true });
}

function requireSameCanvasTarget(previous, target) {
  if (previous && previous.userId !== target.userId) {
    throw new CanvasVerificationError("Your Canvas account changed. Reopen the assignment or quiz.");
  }
  if (previous && (previous.origin !== target.origin || previous.courseId !== target.courseId
    || previous.targetType !== target.targetType || previous.targetId !== target.targetId)) {
    throw new CanvasVerificationError("This Canvas overview changed. Reopen the assignment or quiz.");
  }
}

async function runCanvasResults(request, action) {
  if (!request || !isCurrentCanvasPanel(request) || request.busy || !canvasRuntimeAvailable()) return;
  request.busy = true;
  const scanStarted = action === "compare" ? performance.now() : undefined;
  request.controller = new AbortController();
  request.widerCanceled = false;
  let timeout = setTimeout(() => request.controller.abort(), canvasVerificationTimeoutMs);
  let verified = false;
  try {
    request.panel.render("loading");
    const { target, overview } = await verifyCanvasOverview(location.href, request.controller.signal);
    clearTimeout(timeout);
    if (!isCurrentCanvasPanel(request)) return;
    requireSameCanvasTarget(request.target, target);
    request.target = target;
    verified = true;

    if (action !== "check") {
      if (action !== "wider") request.partial = undefined;
      request.comparison = undefined;
      request.scanAttempt = undefined;
      request.widerFeedback = undefined;
    }
    if (action === "clear") {
      await messageResultsCache(target, "clear");
      if (!isCurrentCanvasPanel(request)) return;
      request.result = undefined;
      request.widerProgress = undefined;
      request.initialFiles = undefined;
      request.panel.render("empty", { status: "Saved results for this course were cleared.", canRefresh: true });
    } else if (action === "check") {
      renderCanvasResults(request, request.partial?.status, request.partial?.result);
    } else {
      timeout = setTimeout(() => request.controller.abort(), canvasDiscoveryTimeoutMs);
      if (action === "wider") {
        request.canCancelWider = true;
        renderCanvasResults(request, undefined, request.result ?? request.partial?.result, "Searching more course files…");
        await searchWiderCanvasMaterials(request, target, overview);
      } else {
        await openOrDiscoverMaterials(request, target, overview, action, scanStarted);
      }
    }
  } catch (error) {
    if (!isCurrentCanvasPanel(request)) return;
    if (handleCanvasRuntimeError(error)) return;
    if (verified && !(error instanceof CanvasVerificationError)) {
      let message = action === "clear" ? "Could not clear the saved course results."
        : request.result ? "Refresh failed. Showing the previous scan." : "Could not finish discovering course materials.";
      if (action === "wider") {
        message = request.widerCanceled ? "Wider search canceled."
          : request.controller.signal.aborted ? "Wider search reached its time limit."
            : error instanceof CanvasApiError && [403, 404, 410].includes(error.status) ? "Canvas did not provide the course Files listing."
              : error.rateLimited || (error instanceof CanvasApiError && error.status === 429) ? "Canvas paused file requests. Try again in a moment."
                : "Could not finish searching more course files.";
        if (request.result) message += " Showing saved results.";
      }
      renderCanvasResults(request, message, request.result ?? request.partial?.result);
    } else {
      request.result = undefined;
      request.partial = undefined;
      request.comparison = undefined;
      request.scanAttempt = undefined;
      request.widerProgress = undefined;
      request.initialFiles = undefined;
      const status = error instanceof CanvasVerificationError ? error.message : canvasAccessMessage;
      request.panel.render("error", { status });
    }
  } finally {
    clearTimeout(timeout);
    request.canCancelWider = false;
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
  for (const [button, action] of [[panel.refresh, "refresh"], [panel.clear, "clear"], [panel.compare, "compare"],
    [panel.searchMore, "wider"]]) {
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      panel.heading.focus({ preventScroll: true });
      void runCanvasResults(request, action);
    });
  }
  panel.cancelSearch.addEventListener("click", (event) => {
    if (event.isTrusted) cancelWiderCanvasSearch(request);
  });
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
