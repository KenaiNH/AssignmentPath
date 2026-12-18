import { extractLocalOfficeDocument } from "./office-text.mjs";

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "parse-local-document" || sender.id !== chrome.runtime.id || sender.tab) return;
  if (!Object.hasOwn(materialFileMimeTypes, message.format) || typeof message.data !== "string"
    || message.data.length > Math.ceil(maxMaterialDownloadBytes / 3) * 4) return;

  Promise.resolve().then(async () => {
    const bytes = Uint8Array.from(atob(message.data), (char) => char.charCodeAt(0));
    if (bytes.length > maxMaterialDownloadBytes) throw new Error("Document exceeds the extraction size limit.");
    if (message.format === "pdf") {
      const { extractLocalPdf } = await import("./pdf-text.mjs");
      return extractLocalPdf(bytes, { pageLimit: maxLectureLocations, textLimit: maxLectureLocationText, ocr: true });
    }
    return extractLocalOfficeDocument(bytes, message.format, {
      slideLimit: maxLectureLocations,
      textLimit: message.format === "pptx" ? maxLectureLocationText : maxMaterialText,
      ocr: true,
    });
  }).then((result) => respond({ ok: true, result }), () => respond({ ok: false }));
  return true;
});
