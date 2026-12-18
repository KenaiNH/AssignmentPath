import { AnnotationMode, getDocument, PDFWorker } from "./vendor/pdfjs/pdf.min.mjs";
import { lectureLocations } from "./lecture-locations.mjs";
import { maxOcrImageSide, recoverLectureOcr } from "./local-ocr.mjs";
const assets = new URL("./vendor/pdfjs/", import.meta.url);
const pdfTextTimeoutMs = 4500;

async function readPageText(pdf, number, limit) {
  const page = await pdf.getPage(number);
  const reader = page.streamTextContent().getReader();
  let text = "";
  let capped = false;
  try {
    while (!capped) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const item of value.items) {
        const fragment = item.str?.trim();
        if (!fragment) continue;
        const remaining = limit - text.length;
        const part = text ? ` ${fragment}` : fragment;
        text += part.slice(0, remaining);
        capped = part.length > remaining;
        if (capped) break;
      }
    }
  } finally {
    if (capped) void reader.cancel().catch(() => {});
    reader.releaseLock();
    page.cleanup();
  }
  return { text: text.trim(), capped };
}

async function renderOcrPage(pdf, number, signal) {
  const page = await pdf.getPage(number);
  let render;
  const abort = () => render?.cancel();
  try {
    signal.throwIfAborted();
    const { width, height } = page.getViewport({ scale: 1 });
    const longest = Math.max(width, height);
    if (!Number.isFinite(longest) || longest <= 0 || width <= 0 || height <= 0) return [];
    const viewport = page.getViewport({ scale: Math.min(2.5, maxOcrImageSide / longest) });
    const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    render = page.render({
      canvas, canvasContext: canvas.getContext("2d", { alpha: false }), viewport, annotationMode: AnnotationMode.DISABLE,
    });
    signal.addEventListener("abort", abort, { once: true });
    await render.promise;
    signal.throwIfAborted();
    return [await canvas.convertToBlob()];
  } finally {
    signal.removeEventListener("abort", abort);
    page.cleanup();
  }
}

export async function extractLocalPdf(bytes, { pageLimit, textLimit, ocr = false }) {
  const port = new Worker(new URL("pdf.worker.min.mjs", assets), { type: "module" });
  const worker = new PDFWorker({ port });
  const task = getDocument({
    data: bytes,
    worker,
    cMapUrl: new URL("cmaps/", assets).href,
    cMapPacked: true,
    standardFontDataUrl: new URL("standard_fonts/", assets).href,
    useWorkerFetch: false,
    useWasm: false,
    isEvalSupported: false,
    disableFontFace: true,
    stopAtErrors: true,
    verbosity: 0,
  });
  let timer;
  let pdf;
  let stopped = false;
  const segments = [];
  const ocrLocations = [];
  const coverage = { total: 0, noText: [], hidden: 0, timedOut: false };
  let cappedText = false;

  async function readPages() {
    pdf = await task.promise;
    if (stopped) return;
    coverage.total = pdf.numPages;
    for (const number of lectureLocations(pdf.numPages, pageLimit)) {
      const { text, capped } = await readPageText(pdf, number, textLimit);
      if (stopped) return;
      cappedText ||= capped;
      if (text) segments.push({ page: number, text });
      else coverage.noText.push(number);
      if (ocr && !/\p{L}/u.test(text)) ocrLocations.push(number);
    }
  }

  try {
    await Promise.race([
      readPages(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          stopped = true;
          coverage.timedOut = true;
          if (coverage.total) resolve();
          else reject(new Error("PDF text extraction timed out."));
        }, pdfTextTimeoutMs);
      }),
    ]);
    clearTimeout(timer);
    const truncated = cappedText || coverage.timedOut || segments.length + coverage.noText.length < coverage.total;
    const extraction = { segments, truncated, coverage };
    if (!ocr || coverage.timedOut) return extraction;
    return await recoverLectureOcr(extraction, {
      locator: "page", locations: ocrLocations, textLimit,
      render: (number, signal) => renderOcrPage(pdf, number, signal),
    });
  } finally {
    clearTimeout(timer);
    // Stop the underlying parse even if the document never reaches a valid page.
    void task.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
