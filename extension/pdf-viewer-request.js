const pdfViewerRequests = new Map();
const pdfViewerRequestMs = 30000;

async function openPdfViewer(target, fileId, page, sender) {
  const path = materialPath({ type: "file", id: fileId }, target.courseId);
  if (!path || !Number.isSafeInteger(page) || page < 1) return false;

  const key = crypto.randomUUID();
  const url = new URL(chrome.runtime.getURL("pdf-viewer.html"));
  url.searchParams.set("request", key);
  url.searchParams.set("file", new URL(path, target.origin).href);
  url.searchParams.set("page", String(page));
  const request = { url: url.href, target, fileId, sourceTab: sender.tab.id, sourceDocument: sender.documentId };
  pdfViewerRequests.set(key, request);
  const timeout = setTimeout(() => pdfViewerRequests.delete(key), pdfViewerRequestMs);
  request.timeout = timeout;
  try {
    request.viewer = chrome.tabs.create({ url: request.url, windowId: sender.tab.windowId });
    await request.viewer;
    return true;
  } catch (error) {
    clearTimeout(timeout);
    pdfViewerRequests.delete(key);
    throw error;
  }
}

async function takePdfViewerRequest(key, sender) {
  const request = pdfViewerRequests.get(key);
  if (!request || sender.url !== request.url || !sender.tab) return {};
  const viewer = await request.viewer;
  if (sender.tab.id !== viewer?.id || pdfViewerRequests.get(key) !== request) return {};
  pdfViewerRequests.delete(key);
  clearTimeout(request.timeout);

  const { target, fileId } = request;
  const askCanvas = (type) => chrome.tabs.sendMessage(request.sourceTab, { type, target, fileId },
    { documentId: request.sourceDocument });
  const result = await askCanvas("canvas-pdf-bytes");
  if (result?.data || result?.oversized) return result;
  if (!result?.hostedUrl) return {};

  const hosted = await readHostedCanvasDocument(target.origin, "pdf", result.hostedUrl);
  if (hosted.data && !(await askCanvas("canvas-pdf-session"))?.verified) return {};
  return { ...hosted, label: result.label };
}
