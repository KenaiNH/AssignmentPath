function canvasUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".instructure.com") ? url : null;
  } catch {
    return null;
  }
}

function canvasId(value) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && /^[1-9]\d*$/.test(value) ? value : null;
}

function canvasRoute(url) {
  if (!url) return null;
  const path = url.pathname.replace(/\/$/, "");
  const match = /^\/courses\/(\d+)\/(assignments|quizzes|modules\/items)\/(\d+)$/.exec(path);
  if (!match || url.searchParams.has("attempt") || url.searchParams.has("preview")
    || url.searchParams.get("display") === "borderless") return null;

  const [, courseId, resource, targetId] = match;
  return { path, courseId, resource, targetId, moduleItem: resource === "modules/items" };
}
