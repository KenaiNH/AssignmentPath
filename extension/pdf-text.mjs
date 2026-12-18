import { getDocument, PDFWorker } from "./vendor/pdfjs/pdf.min.mjs";
const assets = new URL("./vendor/pdfjs/", import.meta.url);
const pdfTextTimeoutMs = 4500;

export async function extractLocalPdf(bytes, { pageLimit, textLimit }) {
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

  async function readPages() {
    const pdf = await task.promise;
    const segments = [];
    let remaining = textLimit;
    const pages = Math.min(pdf.numPages, pageLimit);
    let truncated = pages < pdf.numPages;
    for (let number = 1; number <= pages && remaining > 0; number += 1) {
      const page = await pdf.getPage(number);
      const reader = page.streamTextContent().getReader();
      let text = "";
      try {
        while (remaining > 0) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!item.str?.trim() || remaining <= 0) continue;
            const fragment = `${text ? " " : ""}${item.str.trim()}`.slice(0, remaining);
            text += fragment;
            remaining -= fragment.length;
          }
        }
      } finally {
        if (remaining === 0) {
          truncated = true;
          void reader.cancel(new Error("PDF text limit reached.")).catch(() => {});
        }
        reader.releaseLock();
        page.cleanup();
      }
      if (text) segments.push({ page: number, text });
    }
    return { segments, truncated };
  }

  try {
    return await Promise.race([
      readPages(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("PDF text extraction timed out.")), pdfTextTimeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // Stop the underlying parse even if the document never reaches a valid page.
    void task.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
