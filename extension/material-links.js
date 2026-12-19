const materialScanOutcomes = ["read", "deferred", "oversized", "unavailable", "unsupported", "failed"];
const widerScanStates = ["more", "end", "limit"];
const canvasMaterialSources = ["direct", "named-module", "same-module", "neighbor", "topic-module", "filename", "course-file"];

function materialPdfPages(value) {
  return Array.isArray(value) ? [...new Set(value.slice(0, 3).filter((page) => Number.isSafeInteger(page) && page > 0))]
    .sort((first, second) => first - second) : [];
}

function materialPath(material, courseId) {
  if (!material || typeof material.id !== "string") return null;
  const { type, id } = material;
  if (!canvasId(courseId)) return null;

  const course = `/courses/${courseId}`;
  if (type === "file" && canvasId(id)) return `${course}/files/${id}`;
  if (type === "module-item" && canvasId(id)) return `${course}/modules/items/${id}`;
  if (type === "page" && id.length <= 255 && /^[\p{L}\p{N}_-][\p{L}\p{N}\p{M}_.-]*$/u.test(id)) {
    return `${course}/pages/${encodeURIComponent(id)}`;
  }
  return null;
}

function materialPdfPageMatches(material, courseId) {
  if (material?.type !== "file" || !materialPath(material, courseId)) return [];
  return materialPdfPages(material.pdfPages).map((page) => ({ page, fileId: material.id }));
}
