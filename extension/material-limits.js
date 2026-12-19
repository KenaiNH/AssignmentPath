const maxMaterialDownloadBytes = 5 * 1024 * 1024;
const maxPowerPointDownloadBytes = 10 * 1024 * 1024;
const maxLectureLocations = 60;
const maxLectureLocationText = 2000;
const maxMaterialText = 40000;
const maxSemanticSections = 96;
const maxSemanticText = 1500;
const maxCourseSearchMaterials = 64;

function materialDownloadLimit(format) {
  return format === "pptx" ? maxPowerPointDownloadBytes : maxMaterialDownloadBytes;
}

function validSemanticInput(query, sections) {
  const validText = (value) => typeof value === "string" && Boolean(value.trim()) && value.length <= maxSemanticText;
  return validText(query) && Array.isArray(sections) && sections.length > 0
    && sections.length <= maxSemanticSections && sections.every(validText);
}
const materialFileMimeTypes = Object.freeze({
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
});

function materialFileFormat(contentType, ...names) {
  const mediaType = typeof contentType === "string" ? contentType.split(";", 1)[0].trim().toLowerCase() : "";
  const mimeFormat = Object.keys(materialFileMimeTypes).find((format) => materialFileMimeTypes[format] === mediaType);
  if (mimeFormat) return mimeFormat;
  for (const name of names) {
    const extension = typeof name === "string" ? /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() : undefined;
    if (Object.hasOwn(materialFileMimeTypes, extension)) return extension;
  }
  return undefined;
}
const materialExtractorVersions = Object.freeze({
  page: "page-text-1/pdfjs-6.5.438-1",
  pdf: "pdf-lecture-text-3/pdfjs-6.5.438-ocr1",
  docx: "word-text-1",
  pptx: "powerpoint-text-3/ocr1",
});
