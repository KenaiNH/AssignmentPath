const maxMaterialDownloadBytes = 5 * 1024 * 1024;
const maxPdfPages = 12;
const maxPowerPointSlides = 24;
const maxMaterialText = 40000;
const materialFileMimeTypes = Object.freeze({
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
});
const materialExtractorVersions = Object.freeze({
  page: "page-text-1/pdfjs-6.5.438-1",
  pdf: "page-text-1/pdfjs-6.5.438-1",
  docx: "word-text-1",
  pptx: "powerpoint-text-1",
});
