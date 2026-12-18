const canvasSignInMessage = "AssignmentPath could not verify your Canvas session. Sign in to Canvas and reopen the link.";
const canvasAccessMessage = "AssignmentPath could not verify access to this Canvas overview.";

class CanvasVerificationError extends Error {}

class CanvasApiError extends Error {
  constructor(response) {
    super(`Canvas returned HTTP ${response.status}.`);
    this.status = response.status;
    this.retryAfter = response.headers.get("retry-after");
  }
}

async function readCanvasApi(origin, path, signal) {
  const endpoint = new URL(path, origin);
  if (endpoint.origin !== origin || endpoint.username || endpoint.password || !endpoint.pathname.startsWith("/api/v1/")) {
    throw new Error("Invalid Canvas API endpoint.");
  }
  const response = await fetch(endpoint, {
    method: "GET",
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "manual",
    cache: "no-store",
    headers: { Accept: "application/json+canvas-string-ids" },
    signal,
  });

  const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (response.type === "opaqueredirect" || response.status === 401 || (response.ok && mediaType === "text/html")) {
    throw new CanvasVerificationError(canvasSignInMessage);
  }
  if (response.url !== endpoint.href || response.redirected) throw new Error("Unexpected Canvas response URL.");
  if (!response.ok) throw new CanvasApiError(response);
  if (!["application/json", "application/json+canvas-string-ids"].includes(mediaType)) {
    throw new Error("Unexpected Canvas response type.");
  }

  const body = await response.text();
  const prefix = "while(1);";
  return {
    data: JSON.parse(body.startsWith(prefix) ? body.slice(prefix.length) : body),
    pagination: response.headers.get("link"),
  };
}

async function readCanvasUserId(origin, signal) {
  let profile;
  try {
    ({ data: profile } = await readCanvasApi(origin, "/api/v1/users/self/profile", signal));
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new CanvasVerificationError(canvasSignInMessage);
  }
  const userId = canvasId(profile?.id);
  if (!userId) throw new CanvasVerificationError(canvasSignInMessage);
  return userId;
}

async function verifyCanvasOverview(href, signal) {
  const url = canvasUrl(href);
  const route = canvasRoute(url);
  if (!route || route.moduleItem) throw new CanvasVerificationError(canvasAccessMessage);

  const userId = await readCanvasUserId(url.origin, signal);
  let overview;
  try {
    ({ data: overview } = await readCanvasApi(url.origin, `/api/v1${route.path}`, signal));
  } catch (error) {
    if (signal?.aborted || error instanceof CanvasVerificationError) throw error;
    throw new CanvasVerificationError(canvasAccessMessage);
  }
  if (canvasId(overview?.id) !== route.targetId || (overview.locked_for_user === true && overview.lock_info?.can_view !== true)
    || overview.published === false
    || (overview.course_id != null && canvasId(overview.course_id) !== route.courseId)) {
    throw new CanvasVerificationError(canvasAccessMessage);
  }
  if (await readCanvasUserId(url.origin, signal) !== userId) {
    throw new CanvasVerificationError("Your Canvas account changed. Reopen the assignment or quiz.");
  }

  const classicQuizId = route.resource === "assignments" ? canvasId(overview.quiz_id) : null;
  const title = overview.name ?? overview.title;
  return {
    target: {
      origin: url.origin,
      userId,
      courseId: route.courseId,
      targetType: classicQuizId || route.resource === "quizzes" ? "quiz" : "assignment",
      targetId: classicQuizId ?? route.targetId,
    },
    overview: {
      path: route.path,
      title: typeof title === "string" ? title : "",
      description: typeof overview.description === "string" ? overview.description : "",
      assignmentId: route.resource === "assignments" ? route.targetId : canvasId(overview.assignment_id),
      moduleItemId: canvasId(url.searchParams.get("module_item_id")),
      date: overview.due_at ?? overview.unlock_at ?? overview.created_at,
    },
  };
}
