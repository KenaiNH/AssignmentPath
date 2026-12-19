const maxMaterialDownloads = 4;
const extractionBudgetMs = 15000;
const canvasFileRedirect = Symbol("Canvas file download redirected");

class CanvasMaterialDownloadError extends Error {
  constructor(cause, rateLimited = cause instanceof CanvasApiError && cause.status === 429) {
    super("Material download was interrupted.", { cause });
    this.rateLimited = rateLimited;
  }
}

function extractCanvasHtmlText(html) {
  const content = canvasHtmlTemplate(typeof html === "string" ? html : "");
  for (const element of content.querySelectorAll("script, style, template, noscript, iframe, object, embed, audio, video, svg, [hidden], [aria-hidden='true']")) {
    element.remove();
  }
  for (const element of content.querySelectorAll("[style]")) {
    if (element.style?.display === "none" || element.style?.visibility === "hidden") element.remove();
  }
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let text = "";
  let truncated = typeof html === "string" && html.length > maxOverviewHtmlLength;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const fragment = node.data.replace(/\s+/g, " ").trim();
    if (!fragment) continue;
    const separator = text ? " " : "";
    const remaining = maxMaterialText - text.length;
    if (fragment.length + separator.length > remaining) {
      text += `${separator}${fragment}`.slice(0, remaining);
      truncated = true;
      break;
    }
    text += separator + fragment;
  }
  return { segments: text ? [{ text }] : [], truncated };
}

function canvasMaterialDownloadUrl(target, candidate) {
  const canonical = new URL(`/courses/${target.courseId}/files/${candidate.id}/download`, target.origin);
  if (typeof candidate.metadata.downloadUrl !== "string" || !candidate.metadata.downloadUrl) return canonical;
  try {
    const endpoint = new URL(candidate.metadata.downloadUrl, target.origin);
    const path = endpoint.pathname.replace(/\/$/, "");
    if (endpoint.protocol === "https:" && endpoint.origin === target.origin && !endpoint.username && !endpoint.password
      && !endpoint.hash && (path === canonical.pathname || path === `/files/${candidate.id}/download`)) return endpoint;
  } catch {
    // The course link can still be ranked from its metadata.
  }
  return null;
}

function canvasFileFormat(candidate) {
  return materialFileFormat(candidate.metadata.contentType, candidate.metadata.filename, candidate.label);
}

function downloadableCanvasMaterial(target, candidate, format) {
  return Object.hasOwn(materialFileMimeTypes, format)
    && !(Number(candidate.metadata.size) > materialDownloadLimit(format)) && canvasMaterialDownloadUrl(target, candidate);
}

function materialExtractionOrder(target, candidates) {
  const downloadable = (candidate) => candidate.type === "file"
    && downloadableCanvasMaterial(target, candidate, canvasFileFormat(candidate));
  const fileFromCourse = candidates.find((candidate) => ["topic-module", "filename", "course-file"].includes(candidate.source)
    && downloadable(candidate));
  if (!fileFromCourse) return candidates;

  // Leave one download for a course-wide result when the assignment's module would use the entire budget.
  let precedingFiles = 0;
  const slot = candidates.findIndex((candidate) => downloadable(candidate)
    && ++precedingFiles >= maxMaterialDownloads && candidate.source !== "direct");
  if (slot < 0 || slot >= candidates.indexOf(fileFromCourse)) return candidates;
  const ordered = candidates.filter((candidate) => candidate !== fileFromCourse);
  ordered.splice(slot, 0, fileFromCourse);
  return ordered;
}

async function readCanvasMaterialFile(target, candidate, format, signal) {
  const endpoint = downloadableCanvasMaterial(target, candidate, format);
  if (!endpoint) return null;
  const response = await fetch(endpoint, {
    method: "GET", mode: "same-origin", credentials: "same-origin", redirect: "manual", cache: "no-store", signal,
  });
  if (response.type === "opaqueredirect") return canvasFileRedirect;
  if (response.status === 401) throw new CanvasVerificationError(canvasSignInMessage);
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel();
    throw new CanvasApiError(response);
  }
  return readMaterialFileBytes(response, endpoint, format);
}

async function resolveHostedMaterialDownload(target, candidate, signal) {
  if (typeof target.origin !== "string" || canvasUrl(target.origin)?.origin !== target.origin
    || typeof candidate.id !== "string" || canvasId(candidate.id) !== candidate.id) return null;
  try {
    const { data } = await readCanvasApi(target.origin, `/api/v1/files/${candidate.id}/public_url`, signal);
    return canvasHostedFileUrl(target.origin, data?.public_url);
  } catch (error) {
    if (error instanceof CanvasApiError && [403, 404, 410].includes(error.status)) return null;
    throw error;
  }
}

async function canvasMaterialVersion(candidate, format) {
  const { type, id, metadata } = candidate;
  const link = { type, id, label: candidate.label };
  if (type === "page" && metadata.pageId && typeof metadata.body === "string") {
    let version = metadata.updatedAt;
    if (typeof version !== "string" || !Number.isFinite(Date.parse(version))) {
      const bytes = new TextEncoder().encode(metadata.body.slice(0, maxOverviewHtmlLength));
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      version = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    return { type, id: metadata.pageId, format, version, link };
  }
  if (type === "file" && Number.isFinite(Date.parse(metadata.updatedAt)) && Number.isSafeInteger(Number(metadata.size))
    && metadata.size != null && Number(metadata.size) > 0) {
    return { type, id, format, version: `${metadata.updatedAt}:${metadata.size}`, link };
  }
  return null;
}

async function requireCanvasScanUser(target, signal) {
  if (await readCanvasUserId(target.origin, signal) !== target.userId) {
    throw new CanvasVerificationError("Your Canvas account changed. Reopen the assignment or quiz.");
  }
}

async function extractCanvasMaterials(target, candidates, scanToken, signal) {
  const deadline = Date.now() + extractionBudgetMs;
  const texts = new Map();
  const lectureCoverage = new Map();
  const fileOutcomes = new Map();
  let limited = false;
  let interrupted = false;
  let rateLimited = false;
  let downloads = 0;
  let checkedPages = false;

  async function downloadMaterial(candidate, format) {
    if (Number(candidate.metadata.size) > materialDownloadLimit(format)) return { outcome: "oversized" };
    if (!canvasMaterialDownloadUrl(target, candidate)) return { outcome: "unavailable" };
    if (rateLimited || downloads >= maxMaterialDownloads || Date.now() >= deadline) return { outcome: "deferred" };
    downloads += 1;
    const controller = new AbortController();
    const abortDownload = () => controller.abort();
    signal.addEventListener("abort", abortDownload, { once: true });
    const timeout = setTimeout(abortDownload, Math.min(maxMaterialDownloadMs, deadline - Date.now()));
    let bytes;
    let hostedUrl;
    try {
      bytes = await readCanvasMaterialFile(target, candidate, format, controller.signal);
      if (bytes === canvasFileRedirect) hostedUrl = await resolveHostedMaterialDownload(target, candidate, controller.signal);
    } catch (error) {
      if (signal.aborted || error instanceof CanvasVerificationError) throw error;
      throw new CanvasMaterialDownloadError(error);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abortDownload);
    }
    signal.throwIfAborted();
    if (bytes === oversizedCanvasMaterial) return { outcome: "oversized" };
    if (bytes === unavailableCanvasMaterial) return { outcome: "unavailable" };
    if (!bytes) return { outcome: "failed" };
    if (Date.now() >= deadline) return { outcome: "deferred" };
    let text;
    if (bytes === canvasFileRedirect) {
      if (!hostedUrl) return { outcome: "unavailable" };
      const hosted = await messageResultsCache(target, "extract-hosted-document", { scanToken, format, url: hostedUrl.href });
      if (hosted.retryStatus) throw new CanvasMaterialDownloadError(undefined, hosted.retryStatus === 429);
      if (hosted.oversized) return { outcome: "oversized" };
      if (hosted.unavailable) return { outcome: "unavailable" };
      text = hosted.extracted;
    } else {
      text = await messageResultsCache(target, "extract-document", { scanToken, format, data: encodeCanvasMaterial(bytes) });
    }
    await requireCanvasScanUser(target, signal);
    return { extraction: text, outcome: text ? "read" : "failed" };
  }

  for (const candidate of materialExtractionOrder(target, candidates)) {
    signal.throwIfAborted();
    const page = candidate.type === "page" && typeof candidate.metadata.body === "string";
    const format = page ? "page" : candidate.type === "file" ? canvasFileFormat(candidate) : undefined;
    if (!format) {
      if (candidate.type === "file") fileOutcomes.set(candidate.id, "unsupported");
      continue;
    }

    const source = await canvasMaterialVersion(candidate, format);
    let token;
    let indexed = false;
    try {
      let extraction;
      if (source) {
        let claim = await messageResultsCache(target, "material-open", { scanToken, source });
        while (claim.busy && Date.now() < deadline) {
          await waitForCanvas(300, signal);
          claim = await messageResultsCache(target, "material-open", { scanToken, source });
        }
        if (claim.busy) {
          limited = true;
          if (!page) fileOutcomes.set(candidate.id, "deferred");
          continue;
        }
        token = claim.token;
        extraction = claim.extracted;
      }

      if (!extraction && page) {
        if (!checkedPages) {
          await requireCanvasScanUser(target, signal);
          checkedPages = true;
        }
        extraction = extractCanvasHtmlText(candidate.metadata.body);
      } else if (!extraction) {
        const downloaded = await downloadMaterial(candidate, format);
        extraction = downloaded.extraction;
        fileOutcomes.set(candidate.id, downloaded.outcome);
      }
      signal.throwIfAborted();
      if (!extraction || extraction.truncated || extraction.coverage?.noText.length
        || extraction.coverage?.ocrLimited || extraction.coverage?.ocrRetry
        || (!page && !extraction.segments.length)) limited = true;
      if (extraction) {
        if (!page) fileOutcomes.set(candidate.id, "read");
        texts.set(candidate, extraction.segments);
        if (extraction.coverage) lectureCoverage.set(candidate, {
          ...extraction.coverage,
          inspected: extraction.segments.length + extraction.coverage.noText.length + extraction.coverage.hidden,
          unit: format === "pdf" ? "PDF page" : "slide",
        });
      }
      if (token && extraction && !extraction.coverage?.timedOut && !extraction.coverage?.ocrRetry) {
        await messageResultsCache(target, "material-commit", { scanToken, source, token, extraction });
        indexed = true;
      }
    } catch (error) {
      if (signal.aborted || error instanceof CanvasVerificationError) throw error;
      limited = true;
      if (!page && !fileOutcomes.has(candidate.id)) fileOutcomes.set(candidate.id, "failed");
      if (error instanceof CanvasMaterialDownloadError) {
        interrupted = true;
        rateLimited ||= error.rateLimited;
      }
    } finally {
      if (token && !indexed) {
        await messageResultsCache(target, "material-release", { scanToken, source, token }).catch(() => {});
      }
    }
  }
  return { texts, lectureCoverage, fileOutcomes, limited, interrupted, rateLimited };
}
