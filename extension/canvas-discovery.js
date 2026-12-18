const canvasDiscoveryTimeoutMs = 45000;
const maxCanvasMaterials = 20;
const maxOverviewHtmlLength = 250000;
const maxModuleItemLists = 4;
const genericTitleWords = new Set([
  "assignment", "assignments", "chapter", "discussion", "exam", "for", "homework", "introduction",
  "module", "overview", "part", "practice", "quiz", "reading", "review", "study", "test", "the", "unit", "week",
]);

function waitForCanvas(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function nextCanvasPage(header, endpoint) {
  const links = (header ?? "").matchAll(/<([^>]+)>([^<]*)/g);
  for (const [, href, parameters] of links) {
    if (!/;\s*rel\s*=\s*(?:"next"|next)(?:\s*[,;]|\s*$)/i.test(parameters)) continue;
    const next = new URL(href, endpoint);
    const listPath = (url) => url.pathname.replace(/\/$/, "").replace(/\.json$/, "");
    if (next.origin !== endpoint.origin || listPath(next) !== listPath(endpoint)
      || next.username || next.password || next.hash) throw new Error("Invalid Canvas pagination link.");
    return next;
  }
  return null;
}

function canvasResourceAvailable(resource, now) {
  return resource && resource.published !== false && resource.hidden !== true && resource.hidden_for_user !== true
    && resource.hide_from_students !== true && resource.locked !== true && resource.locked_for_user !== true
    && resource.state !== "locked" && resource.workflow_state !== "deleted"
    && !(Date.parse(resource.unlock_at) > now) && !(Date.parse(resource.publish_at) > now)
    && !(Date.parse(resource.lock_at) <= now);
}

function canvasMaterialReference(href, target, path) {
  if (!href?.trim() || href.startsWith("#")) return null;
  let url;
  try { url = new URL(href, new URL(path, target.origin)); } catch { return null; }
  if (url.origin !== target.origin || url.username || url.password) return null;

  const route = url.pathname.replace(/^\/api\/v1(?=\/)/, "");
  const course = `/courses/${target.courseId}/`;
  if (!route.startsWith(course) && !route.startsWith("/files/")) return null;
  const resource = route.startsWith(course) ? route.slice(course.length) : route.slice(1);
  const file = /^files\/([1-9]\d*)(?:\/(?:download|preview))?\/?$/.exec(resource);
  if (file) return { type: "file", id: file[1] };
  const module = /^modules\/items\/([1-9]\d*)\/?$/.exec(resource);
  if (module) return { type: "module-item", id: module[1] };
  const page = /^pages\/([^/]+)\/?$/.exec(resource);
  if (!page) return null;
  try {
    const candidate = { type: "page", id: decodeURIComponent(page[1]) };
    return materialPath(candidate, target.courseId) ? candidate : null;
  } catch {
    return null;
  }
}

function canvasHtmlTemplate(html) {
  const template = document.createElement("template");
  // Template contents stay inert, including images and embedded tools in API-provided HTML.
  template.innerHTML = (html ?? "").slice(0, maxOverviewHtmlLength);
  return template.content;
}

function canvasOverviewLinks(target, overview) {
  const content = canvasHtmlTemplate(overview.description);
  return Array.from(content.querySelectorAll("a[href]"), (anchor) =>
    canvasMaterialReference(anchor.getAttribute("href"), target, overview.path)).filter(Boolean);
}

function visibleCanvasModuleItems(module, items, now) {
  const visible = [];
  for (const item of items.filter(Boolean).sort((first, second) => first.position - second.position)) {
    if (!canvasResourceAvailable(item, now) || !canvasResourceAvailable(item.content_details ?? {}, now)) {
      if (module.require_sequential_progress) break;
      continue;
    }
    visible.push(item);
    const requirement = item.completion_requirement;
    if (module.require_sequential_progress && requirement && requirement.completed !== true) break;
  }
  return visible;
}

function canvasModuleReference(item) {
  if (item?.type === "File") return { type: "file", id: canvasId(item.content_id) };
  if (item?.type === "Page") return { type: "page", id: item.page_url };
  return null;
}

function titleWords(title) {
  if (typeof title !== "string") return [];
  return title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function titleSearchTerms(title) {
  const words = titleWords(title);
  const numberedUnit = /\b(week|chapter|module|unit)\s+(\d+)\b/.exec(words.join(" "))?.[0];
  const topics = [...new Set(words.filter((word) => word.length >= 3 && /\p{L}/u.test(word)
    && !genericTitleWords.has(word)))].sort((first, second) => second.length - first.length);
  return [...(numberedUnit ? [numberedUnit] : []), ...topics].slice(0, 2);
}

async function discoverCanvasMaterials(target, overview, signal) {
  const courseApi = `/api/v1/courses/${target.courseId}`;
  const now = Date.now();
  const links = new Map();
  const checked = new Set();
  let limited = (overview.description?.length ?? 0) > maxOverviewHtmlLength;
  let retriedThrottle = false;

  async function read(endpoint) {
    try {
      return await readCanvasApi(target.origin, endpoint, signal);
    } catch (error) {
      if (!(error instanceof CanvasApiError)) throw error;
      if ([403, 404, 410].includes(error.status)) return null;
      if (error.status !== 429 || retriedThrottle) throw error;
      const retryAfter = error.retryAfter?.trim();
      const delay = !retryAfter ? 1000 : /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now());
      if (!Number.isFinite(delay) || delay > 2000) throw error;
      retriedThrottle = true;
      await waitForCanvas(delay, signal);
      return read(endpoint);
    }
  }

  async function list(path) {
    let endpoint = new URL(path, target.origin);
    const records = [];
    const visited = new Set();
    // Each list is limited to two pages. The number of lists is bounded by the caller.
    while (endpoint && visited.size < 2 && !visited.has(endpoint.href)) {
      visited.add(endpoint.href);
      const response = await read(endpoint);
      if (!response) {
        limited = true;
        return records;
      }
      if (!Array.isArray(response.data)) throw new Error("Unexpected Canvas list response.");
      records.push(...response.data);
      endpoint = nextCanvasPage(response.pagination, endpoint);
    }
    if (endpoint) limited = true;
    return records;
  }

  function addMaterial(material, reason, source, metadata) {
    if (!materialPath(material, target.courseId) || typeof material.label !== "string" || !material.label.trim()) return;
    const key = `${material.type}:${material.id}`;
    if (links.has(key)) return;
    if (links.size >= maxCanvasMaterials) {
      limited = true;
      return;
    }
    links.set(key, {
      ...material, label: material.label.trim().slice(0, 300), reason, source,
      metadata: {
        date: metadata.modified_at ?? metadata.updated_at ?? metadata.created_at,
        updatedAt: metadata.updated_at ?? metadata.modified_at,
        ...(material.type === "page" ? {
          pageId: canvasId(metadata.page_id),
          body: typeof metadata.body === "string" ? metadata.body.slice(0, maxOverviewHtmlLength + 1) : undefined,
        }
          : { contentType: metadata["content-type"], filename: metadata.filename, size: metadata.size, downloadUrl: metadata.url }),
      },
    });
  }

  async function verifyMaterial(reference, reason, source) {
    const path = materialPath(reference, target.courseId);
    if (!path) return;
    const key = `${reference.type}:${reference.id}`;
    if (checked.has(key)) return;
    if (checked.size >= maxCanvasMaterials) {
      limited = true;
      return;
    }
    checked.add(key);
    const metadata = (await read(`/api/v1${path}`))?.data;
    if (!canvasResourceAvailable(metadata, now)) return;
    if (reference.type === "file" && canvasId(metadata.id) === reference.id) {
      addMaterial({ ...reference, label: metadata.display_name ?? metadata.filename }, reason, source, metadata);
    } else if (reference.type === "page" && canvasId(metadata.page_id)) {
      addMaterial({ type: "page", id: metadata.url, label: metadata.title }, reason, source, metadata);
    }
  }

  async function loadModules() {
    const modules = await list(`${courseApi}/modules?include[]=items&include[]=content_details&per_page=25`);
    let itemLists = 0;
    const loaded = [];
    for (const module of modules.filter(Boolean).sort((first, second) => first.position - second.position)) {
      const moduleId = canvasId(module?.id);
      let items = [];
      if (moduleId && canvasResourceAvailable(module, now)) {
        if (Array.isArray(module.items) && !(Number(module.items_count) > module.items.length)) {
          items = module.items;
        } else if (module.items_count !== 0 && module.items_count !== "0") {
          if (itemLists < maxModuleItemLists) {
            itemLists += 1;
            items = await list(`${courseApi}/modules/${moduleId}/items?include[]=content_details&per_page=50`);
          } else {
            limited = true;
          }
        }
      }
      loaded.push({ items, visibleItems: visibleCanvasModuleItems(module, items, now) });
    }
    return loaded;
  }

  let incomplete = false;
  try {
    const references = canvasOverviewLinks(target, overview);
    for (const reference of references) {
      if (reference.type !== "module-item") await verifyMaterial(reference, "Linked in the overview", "direct");
    }

    const modules = await loadModules();
    const itemsById = new Map(modules.flatMap(({ visibleItems }) => visibleItems).map((item) => [canvasId(item.id), item]));
    for (const reference of references) {
      if (reference.type === "module-item") {
        await verifyMaterial(canvasModuleReference(itemsById.get(reference.id)), "Linked in the overview", "direct");
      }
    }

    const containing = new Set();
    modules.forEach(({ items }, index) => {
      if (items.some((item) => (item?.type === "Assignment" && overview.assignmentId && canvasId(item.content_id) === overview.assignmentId)
        || (item?.type === "Quiz" && target.targetType === "quiz" && canvasId(item.content_id) === target.targetId))) {
        containing.add(index);
      }
    });
    const neighboring = new Set();
    for (const index of containing) {
      for (const item of modules[index].visibleItems) await verifyMaterial(canvasModuleReference(item), "Same module as this overview", "same-module");
      for (const neighbor of [index - 1, index + 1]) {
        if (modules[neighbor] && !containing.has(neighbor)) neighboring.add(neighbor);
      }
    }
    for (const index of neighboring) {
      for (const item of modules[index].visibleItems) await verifyMaterial(canvasModuleReference(item), "Neighboring module", "neighbor");
    }

    if (containing.size === 0) {
      const matches = new Map();
      for (const term of titleSearchTerms(overview.title)) {
        const query = new URLSearchParams({ search_term: term, per_page: "30", sort: "name" });
        for (const file of await list(`${courseApi}/files?${query}`)) {
          if (!canvasResourceAvailable(file, now)) continue;
          const id = canvasId(file.id);
          const label = file.display_name ?? file.filename;
          if (!id || !titleWords(label).join(" ").includes(term) || checked.has(`file:${id}`)) continue;
          const match = matches.get(id) ?? { id, label, terms: 0, file };
          match.terms += 1;
          matches.set(id, match);
        }
      }
      for (const { id, label, file } of [...matches.values()].sort((first, second) => second.terms - first.terms)) {
        addMaterial({ type: "file", id, label }, "Filename matches the overview title", "filename", file);
      }
    }
  } catch (error) {
    if (signal.aborted || error instanceof CanvasVerificationError || !links.size) throw error;
    incomplete = true;
  }

  return {
    incomplete,
    candidates: [...links.values()],
    result: {
      links: [...links.values()].map(({ type, id, label, reason }) => ({ type, id, label, reason })),
      scannedAt: Date.now(),
      coverage: limited || incomplete ? "limited" : "complete",
      rankingVersion: "canvas-discovery-1",
    },
  };
}
