importScripts("canvas-routes.js", "material-links.js", "material-limits.js", "material-download.js",
  "results-cache.js", "material-index.js", "document-parser.js", "pdf-viewer-request.js");

const clickLifetimeMs = 8000;
const clicks = new Map();

function recordClick(tabId, source, destination, route) {
  const click = {
    origin: destination.origin,
    route,
    sourceDocument: source,
    started: false,
    confirmed: null,
  };
  clicks.set(tabId, click);
  setTimeout(() => {
    if (clicks.get(tabId) === click) clicks.delete(tabId);
  }, clickLifetimeMs);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0
    || sender.documentLifecycle !== "active" || !sender.documentId || !sender.tab) return;
  if (message?.type === "load-canvas-pdf") {
    takePdfViewerRequest(message.request, sender).then(respond, () => respond({}));
    return true;
  }

  const source = canvasUrl(sender.url);
  if (!source) return;
  if (message?.type === "open-canvas-pdf") {
    const target = verifiedResultsTarget(source, message.target);
    if (!target) return;
    openPdfViewer(target, message.fileId, message.page, sender).then(respond, () => respond(false));
    return true;
  }

  const tabId = sender.tab.id;
  if (message?.type === "canvas-results") {
    const target = verifiedResultsTarget(source, message.target);
    if (!target) return;

    let operation;
    switch (message.action) {
      case "open":
      case "refresh":
        operation = beginCanvasResults(target, message.action === "refresh");
        break;
      case "commit":
        operation = commitCanvasResults(target, message.token, message.result);
        break;
      case "release":
        operation = releaseCanvasResults(target, message.token);
        break;
      case "clear":
        operation = clearCourseResults(target);
        break;
      case "material-open":
        operation = beginMaterialExtraction(target, message.scanToken, message.source);
        break;
      case "course-index":
        operation = readCourseMaterialIndex(target);
        break;
      case "material-commit":
        operation = commitMaterialExtraction(target, message.scanToken, message.source, message.token, message.extraction);
        break;
      case "material-release":
        operation = releaseMaterialExtraction(target, message.scanToken, message.source, message.token);
        break;
      case "extract-document":
        operation = withResultsRecord(target, (saved) => requireResultsClaim(saved, message.scanToken))
          .then(() => parseCanvasDocument(message.format, message.data));
        break;
      case "extract-hosted-document":
        operation = withResultsRecord(target, (saved) => requireResultsClaim(saved, message.scanToken))
          .then(() => parseHostedCanvasDocument(target.origin, message.format, message.url));
        break;
      case "score-semantic":
        operation = withResultsRecord(target, (saved) => requireResultsClaim(saved, message.scanToken))
          .then(() => scoreCanvasSemantic(target, message.query, message.sections));
        break;
      case "score-indexed-semantic":
        operation = scoreCanvasSemantic(target, message.query, message.sections);
        break;
      default:
        return;
    }
    operation.then((result) => respond({ ok: true, result }), () => respond({ ok: false }));
    return true;
  }

  if (message?.type === "canvas-click") {
    const destination = canvasUrl(message.destination);
    const route = canvasRoute(destination);
    if (route && destination.origin === source.origin) {
      recordClick(tabId, sender.documentId, destination, route);
    }
  }

  if (message?.type === "canvas-overview-ready") {
    const click = clicks.get(tabId);
    const confirmed = click?.confirmed;
    if (confirmed?.documentId === sender.documentId && click.origin === source.origin
      && confirmed.path === canvasRoute(source)?.path) {
      clicks.delete(tabId);
      respond(confirmed.path);
    }
  }
});

chrome.webNavigation.onBeforeNavigate.addListener(({ frameId, tabId, url }) => {
  const click = clicks.get(tabId);
  if (frameId !== 0 || !click) return;
  const destination = canvasUrl(url);
  const route = canvasRoute(destination);

  // A module item's own navigation must begin before its redirect can confirm an overview.
  if (!click.confirmed && destination?.origin === click.origin && route) {
    if (route.path === click.route.path) {
      click.started = true;
      return;
    }
    if (click.started && click.route.moduleItem && route.courseId === click.route.courseId && !route.moduleItem) return;
  }
  clicks.delete(tabId);
});

function confirmOverview(details, sameDocument) {
  const click = clicks.get(details.tabId);
  if (details.frameId !== 0 || !click || click.confirmed) return;

  const destination = canvasUrl(details.url);
  const route = canvasRoute(destination);
  const qualifiers = details.transitionQualifiers;
  const userNavigation = details.transitionType !== "reload"
    && !qualifiers.includes("forward_back") && !qualifiers.includes("from_address_bar");
  const expectedDocument = sameDocument ? details.documentId === click.sourceDocument
    : click.started && details.documentId !== click.sourceDocument;
  const expectedRoute = click.route.moduleItem
    ? !sameDocument && qualifiers.includes("server_redirect") && route?.courseId === click.route.courseId
    : route?.path === click.route.path;

  if (details.documentLifecycle !== "active" || !userNavigation || !expectedDocument
    || destination?.origin !== click.origin || !route || route.moduleItem || !expectedRoute) {
    clicks.delete(details.tabId);
    return;
  }

  click.confirmed = { documentId: details.documentId, path: route.path };
  // The new document can also claim the confirmation when its content script starts.
  chrome.tabs.sendMessage(details.tabId, { type: "canvas-overview-open", path: route.path },
    { documentId: details.documentId }).then((accepted) => {
    if (accepted && clicks.get(details.tabId) === click) clicks.delete(details.tabId);
  }).catch(() => {});
}

chrome.webNavigation.onCommitted.addListener((details) => confirmOverview(details, false));
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => confirmOverview(details, true));
chrome.tabs.onRemoved.addListener((tabId) => clicks.delete(tabId));
