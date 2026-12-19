import { getDocument, PDFWorker } from "./vendor/pdfjs/pdf.min.mjs";

const assets = new URL("./vendor/pdfjs/", import.meta.url);

export function openLocalPdf(bytes) {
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
  return { task, close() {
    void task.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  } };
}
