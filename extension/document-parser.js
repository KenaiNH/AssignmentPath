const documentOffscreenPath = "document-offscreen.html";
let creatingDocumentParser;
const pendingCanvasRedirects = new Map();

chrome.webRequest.onHeadersReceived.addListener((details) => {
  if (details.initiator !== chrome.runtime.getURL("").slice(0, -1) || details.statusCode < 300 || details.statusCode >= 400) return;
  const listeners = pendingCanvasRedirects.get(details.url);
  if (!listeners) return;
  const location = details.responseHeaders?.find(({ name }) => name.toLowerCase() === "location")?.value;
  for (const resolve of listeners) resolve(location);
}, { urls: [ `${canvasFileServiceOrigin}/files/*` ] }, ["responseHeaders"]);

async function fetchHostedCanvasFile(endpoint) {
  let resolve;
  const location = new Promise((done) => { resolve = done; });
  const listeners = pendingCanvasRedirects.get(endpoint.href) ?? new Set();
  listeners.add(resolve);
  pendingCanvasRedirects.set(endpoint.href, listeners);
  const options = {
    credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(maxMaterialDownloadMs),
  };
  try {
    const response = await fetch(endpoint, { ...options, redirect: "manual" });
    if (response.type !== "opaqueredirect") return { response, endpoint };

    // Fetch hides redirect headers. Read this request's Location via webRequest and validate it before fetching.
    let timeout;
    try {
      const redirected = await Promise.race([location, new Promise((done) => { timeout = setTimeout(done, 750); })]);
      const delivery = canvasFileDeliveryUrl(endpoint, redirected);
      if (!delivery) return null;
      return { response: await fetch(delivery, { ...options, redirect: "error" }), endpoint: delivery };
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    listeners.delete(resolve);
    if (!listeners.size) pendingCanvasRedirects.delete(endpoint.href);
  }
}

async function prepareDocumentParser() {
  if (!chrome.offscreen) throw new Error("Document extraction is unavailable in this Chrome version.");
  if (!creatingDocumentParser) {
    creatingDocumentParser = (async () => {
      const url = chrome.runtime.getURL(documentOffscreenPath);
      const existing = chrome.runtime.getContexts
        ? await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] })
        : (await clients.matchAll()).filter((client) => client.url === url);
      if (!existing.length) {
        await chrome.offscreen.createDocument({
          url: documentOffscreenPath,
          reasons: ["WORKERS", "DOM_PARSER"],
          justification: "Extract text locally from PDFs and Office documents for Canvas material ranking.",
        });
      }
    })().finally(() => { creatingDocumentParser = undefined; });
  }
  await creatingDocumentParser;
}

async function parseCanvasDocument(format, data) {
  if (!Object.hasOwn(materialFileMimeTypes, format) || typeof data !== "string" || !data
    || data.length > Math.ceil(materialDownloadLimit(format) / 3) * 4) {
    throw new Error("Invalid document extraction input.");
  }
  await prepareDocumentParser();
  const response = await chrome.runtime.sendMessage({ type: "parse-local-document", format, data });
  if (!response?.ok) throw new Error("Could not extract document text.");
  return response.result;
}

async function readHostedCanvasDocument(origin, format, value) {
  const endpoint = canvasHostedFileUrl(origin, value);
  if (!endpoint || !Object.hasOwn(materialFileMimeTypes, format)) return {};
  const download = await fetchHostedCanvasFile(endpoint);
  if (!download) return {};
  const { response } = download;
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel();
    return { retryStatus: response.status };
  }
  const bytes = await readMaterialFileBytes(response, download.endpoint, format);
  if (bytes === oversizedCanvasMaterial) return { oversized: true };
  if (bytes === unavailableCanvasMaterial) return { unavailable: true };
  return bytes ? { data: encodeCanvasMaterial(bytes) } : {};
}

async function parseHostedCanvasDocument(origin, format, value) {
  const { data, ...status } = await readHostedCanvasDocument(origin, format, value);
  return data ? { extracted: await parseCanvasDocument(format, data) } : status;
}

async function scoreCanvasSemantic(target, query, sections) {
  if (!validSemanticInput(query, sections)) throw new Error("Invalid semantic comparison input.");
  await prepareDocumentParser();
  const scope = JSON.stringify([target.origin, target.userId, target.courseId]);
  const response = await chrome.runtime.sendMessage({ type: "score-local-semantic", scope, query, sections });
  if (response?.timedOut) return { timedOut: true };
  const scores = response?.scores;
  if (!response?.ok || !Array.isArray(scores) || scores.length !== sections.length
    || scores.some((score) => !Number.isFinite(score) || score < 0 || score > 1)) {
    throw new Error("Could not score materials with the local model.");
  }
  return { scores };
}
