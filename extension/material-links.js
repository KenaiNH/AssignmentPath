const materialScanOutcomes = ["read", "deferred", "oversized", "unavailable", "unsupported", "failed"];
const widerScanStates = ["more", "end", "limit"];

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
