function canvasUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".instructure.com") ? url : null;
  } catch {
    return null;
  }
}

function canvasRoute(url) {
  if (!url) return null;
  const path = url.pathname.replace(/\/$/, "");
  const match = /^\/courses\/(\d+)\/(assignments|quizzes|modules\/items)\/(\d+)$/.exec(path);
  if (!match || url.searchParams.has("attempt") || url.searchParams.has("preview")
    || url.searchParams.get("display") === "borderless") return null;

  return { path, courseId: match[1], moduleItem: match[2] === "modules/items" };
}
