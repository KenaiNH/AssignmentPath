const panelTheme = matchMedia("(prefers-color-scheme: dark)");
let currentPanel;

function currentOverviewPath() {
  const route = canvasRoute(canvasUrl(location.href));
  return route?.moduleItem ? undefined : route?.path;
}

function closeCanvasPanel() {
  if (!currentPanel) return;
  clearTimeout(currentPanel.timer);
  currentPanel.host?.remove();
  currentPanel = undefined;
}

async function mountCanvasPanel(request) {
  const styleResponse = await fetch(chrome.runtime.getURL("styles.css"));
  if (!styleResponse.ok) throw new Error("AssignmentPath stylesheet could not be loaded.");
  const stylesheet = new CSSStyleSheet();
  stylesheet.replaceSync(await styleResponse.text());

  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  if (currentPanel !== request || currentOverviewPath() !== request.path) return;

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
  const panel = createMaterialsPanel((path) => chrome.runtime.getURL(path));
  panel.setTheme(panelTheme.matches ? "dark" : "light");
  shadow.append(panel.element);
  shadow.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && currentPanel === request) closeCanvasPanel();
  });

  request.host = host;
  request.panel = panel;
  content.after(host);
  panel.render("loading");
  panel.heading.focus({ preventScroll: true });
  request.timer = setTimeout(() => {
    if (currentPanel === request && currentOverviewPath() === request.path) panel.render("results");
  }, samplePanelDelayMs);
}

function openCanvasPanel(path) {
  if (!path || currentOverviewPath() !== path) return false;
  if (currentPanel?.path === path) return true;

  closeCanvasPanel();
  const request = { path };
  currentPanel = request;
  mountCanvasPanel(request).catch((error) => {
    if (currentPanel === request) closeCanvasPanel();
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
  chrome.runtime.sendMessage({ type: "canvas-click", destination: destination.href }).catch(() => {});
}, { capture: true });

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id === chrome.runtime.id && message?.type === "canvas-overview-open") {
    respond(openCanvasPanel(message.path));
  }
});

navigation.addEventListener("currententrychange", () => {
  if (currentPanel && currentOverviewPath() !== currentPanel.path) closeCanvasPanel();
});
window.addEventListener("pagehide", closeCanvasPanel);
panelTheme.addEventListener("change", () => {
  currentPanel?.panel?.setTheme(panelTheme.matches ? "dark" : "light");
});

if (currentOverviewPath()) {
  chrome.runtime.sendMessage({ type: "canvas-overview-ready" }).then(openCanvasPanel).catch(() => {});
}
