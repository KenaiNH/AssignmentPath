const canvasDiscoveryTimeoutMs = 45000;
const maxCanvasMaterials = 20;
const maxOverviewHtmlLength = 250000;
const maxModuleItemLists = 4;
const courseFileSlots = 4;
const maxTopicalModuleFiles = 4;
const widerFilesPageSize = 15;
const maxWiderFilesPages = 8;
const genericTitleWords = new Set([
  "assignment", "assignments", "chapter", "discussion", "exam", "for", "homework", "introduction",
  "module", "overview", "part", "practice", "quiz", "reading", "review", "study", "test", "the", "unit", "week",
]);
const genericSearchWords = new Set([
  "compare", "describe", "discuss", "essay", "exercise", "explain", "final", "lab", "midterm", "paper", "project",
  "provide", "report", "submit", "write",
]);
const genericTopicWords = new Set([
  ...genericSearchWords, "article", "build", "canvas", "class", "course", "cybersecurity", "data", "event", "example", "file",
  "investigate", "investigating", "learn", "lecture", "machine", "material", "model", "really", "resource", "section", "security",
  "slide", "system", "task", "topic",
]);
const rankingStopWords = new Set([
  "about", "after", "also", "and", "answer", "answers", "are", "before", "can", "docx", "each", "from", "have", "how",
  "include", "included", "includes", "instructions", "into", "key", "keys", "may", "more", "multiple", "must", "not", "notes", "one",
  "only", "out", "pdf", "please", "pptx", "should", "solution", "solutions",
  "than", "that", "their", "then", "there", "these", "they", "this", "through", "use", "used", "was", "were",
  "what", "when", "where", "which", "who", "will", "with", "would", "you", "your",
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

function relevanceWords(text) {
  return titleWords(text).filter((word) => word.length >= 3 && word.length <= 40 && /\p{L}/u.test(word)
    && !rankingStopWords.has(word) && !genericTitleWords.has(word));
}

const relatedWordForms = new Map([
  ["cluster", ["clustered", "clustering"]],
  ["classify", ["classified", "classifier", "classification", "classifies", "classifying"]],
  ["detect", ["detected", "detecting", "detection"]],
  ["evaluate", ["evaluated", "evaluating", "evaluation"]],
  ["train", ["trained", "training"]],
  ["predict", ["predicted", "predicting", "prediction"]],
  ["monitor", ["monitored", "monitoring"]],
  ["measure", ["measured", "measuring", "measurement"]],
  ["join", ["joined", "joining"]],
  ["normalize", ["normalized", "normalizing", "normalization"]],
].flatMap(([form, variants]) => variants.map((variant) => [variant, form])));

function materialWordForm(word) {
  let singular = word;
  if (word.length > 4 && /[^aeiou]ies$/.test(word)) singular = `${word.slice(0, -3)}y`;
  else if (word.length > 4 && /(?:ss|sh|ch|x|z)es$/.test(word)) singular = word.slice(0, -2);
  else if (word.length > 3 && /[a-z][^siu]s$/.test(word) && !["series", "species", "bias", "kmeans"].includes(word)) {
    singular = word.slice(0, -1);
  }
  return relatedWordForms.get(singular) ?? singular;
}

const materialPhraseGroups = [
  ["k means", "kmeans"],
  ["machine learning", "ml"],
  ["decision tree", "classification tree"],
  ["classifier evaluation", "model assessment", "model evaluation"],
  ["false positive rate", "fpr"],
  ["false negative rate", "fnr"],
  ["true positive rate", "tpr"],
  ["left outer join", "left join"],
].map(([name, ...aliases]) => ({ key: name, phrases: [name, ...aliases]
  .map((phrase) => ({ surface: phrase, normalized: phrase.split(" ").map(materialWordForm).join(" ") })) }));

function materialTerms(text) {
  const terms = relevanceWords(text).map((surface) => ({ key: materialWordForm(surface), surface }));
  const normalized = ` ${titleWords(text).map(materialWordForm).join(" ")} `;
  for (const { key, phrases } of materialPhraseGroups) {
    const match = phrases.find(({ normalized: phrase }) => normalized.includes(` ${phrase} `));
    if (match) terms.push({ key, surface: match.surface });
  }
  return terms;
}

function overviewTopicWeights(overview) {
  const weights = new Map();
  const titleKeys = new Set();
  for (const { key } of materialTerms(overview.title)) {
    if (genericTopicWords.has(key)) continue;
    titleKeys.add(key);
    weights.set(key, 4);
  }
  const instructions = overview.description ? extractCanvasHtmlText(overview.description).segments[0]?.text ?? "" : "";
  for (const { key } of materialTerms(instructions)) {
    if (!genericTopicWords.has(key) && !titleKeys.has(key)) weights.set(key, Math.min(3, (weights.get(key) ?? 0) + 1));
  }
  return weights;
}

function topicalModuleFiles(modules, preferred, overview) {
  const weights = overviewTopicWeights(overview);
  const matches = modules.filter((entry) => !preferred.has(entry) && entry.available)
    .flatMap(({ visibleItems }) => visibleItems.filter((item) => item.type === "File"))
    .map((item) => {
      const reference = canvasModuleReference(item);
      const terms = [...new Set(materialTerms(item.title).map(({ key }) => key))].filter((term) => weights.has(term));
      const score = terms.reduce((sum, term) => sum + weights.get(term), 0);
      const titleMatch = terms.some((term) => weights.get(term) === 4);
      const phraseMatch = terms.some((term) => term.includes(" ") && term !== "machine learning");
      return { reference, score, titleMatch, phraseMatch, termCount: terms.length };
    })
    .filter(({ reference, score, titleMatch, phraseMatch, termCount }) => reference?.id
      && (titleMatch || phraseMatch || (score >= 4 && termCount >= 2)));
  const hasDirectTopic = matches.some(({ titleMatch, phraseMatch }) => titleMatch || phraseMatch);
  const seen = new Set();
  return matches.filter(({ titleMatch, phraseMatch }) => !hasDirectTopic || titleMatch || phraseMatch)
    .sort((first, second) => second.score - first.score)
    .filter(({ reference }) => {
      if (seen.has(reference.id)) return false;
      seen.add(reference.id);
      return true;
    })
    .map(({ reference }) => ({ reference, source: "topic-module", reason: "Module file title matches the assignment topic" }));
}

function numberedTopics(text) {
  const names = { mod: "module", wk: "week", ch: "chapter" };
  return new Set(Array.from(titleWords(text).join(" ").matchAll(
    /\b(module|mod|week|wk|chapter|ch|unit)\s*0*(\d{1,4})\b/g,
  ), ([, kind, number]) => `${names[kind] ?? kind} ${Number(number)}`));
}

function namedCanvasModule(name, topics) {
  const numbered = numberedTopics(name);
  if (numbered.size) return [...numbered].some((topic) => topics.has(topic));
  const leadingNumber = typeof name === "string" && /^\s*(\d{1,4})\s*[:.)–—-]/.exec(name);
  return Boolean(leadingNumber && topics.has(`module ${Number(leadingNumber[1])}`));
}

function courseFileSearchTerms(overview, topics) {
  const usefulKeyword = (word) => !genericSearchWords.has(word) && !/^(?:mod(?:ule)?|wk|week|ch(?:apter)?|unit)\d*$/.test(word);
  const words = relevanceWords(overview.title).filter(usefulKeyword);
  const keywords = [...new Set(words)].sort((first, second) => second.length - first.length).slice(0, 2);
  if (keywords.length < 2 && overview.description) {
    const instructions = extractCanvasHtmlText(overview.description).segments[0]?.text ?? "";
    const counts = new Map();
    for (const word of relevanceWords(instructions)) {
      if (usefulKeyword(word) && !keywords.includes(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    keywords.push(...[...counts.keys()].sort((first, second) => counts.get(second) - counts.get(first)
      || second.length - first.length).slice(0, 2 - keywords.length));
  }
  const firstTopic = topics.values().next().value;
  const forms = [...new Set(keywords.map(materialWordForm))];
  return { keywords: forms, queries: firstTopic ? [firstTopic, firstTopic.replace(" ", ""), ...forms] : forms };
}

function canvasMaterialCandidate(material, reason, source, metadata) {
  return {
    ...material, label: material.label.trim().slice(0, 300), reason, source,
    metadata: {
      date: metadata.modified_at ?? metadata.updated_at ?? metadata.created_at,
      updatedAt: metadata.updated_at ?? metadata.modified_at,
      ...(material.type === "page" ? {
        pageId: canvasId(metadata.page_id),
        body: typeof metadata.body === "string" ? metadata.body.slice(0, maxOverviewHtmlLength + 1) : undefined,
      } : { contentType: metadata["content-type"], filename: metadata.filename, size: metadata.size, downloadUrl: metadata.url }),
    },
  };
}

function unavailableModuleFiles(modules) {
  const unavailable = new Set();
  for (const { items } of modules) {
    for (const item of items) {
      if (item?.type === "File" && canvasId(item.content_id)) unavailable.add(canvasId(item.content_id));
    }
  }
  for (const { visibleItems } of modules) {
    for (const item of visibleItems) {
      if (item.type === "File") unavailable.delete(canvasId(item.content_id));
    }
  }
  return unavailable;
}

async function discoverCanvasMaterials(target, overview, signal) {
  const courseApi = `/api/v1/courses/${target.courseId}`;
  const now = Date.now();
  const links = new Map();
  const checked = new Set();
  const topics = numberedTopics(overview.title);
  const isOverviewItem = (item) => (item?.type === "Assignment" && overview.assignmentId && canvasId(item.content_id) === overview.assignmentId)
    || (item?.type === "Quiz" && target.targetType === "quiz" && canvasId(item.content_id) === target.targetId);
  let limited = (overview.description?.length ?? 0) > maxOverviewHtmlLength;
  const unavailableLists = new Set();
  let excludedFiles = new Set();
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

  async function list(path, maxPages = 2) {
    let endpoint = new URL(path, target.origin);
    const records = [];
    const visited = new Set();
    while (endpoint && visited.size < maxPages && !visited.has(endpoint.href)) {
      visited.add(endpoint.href);
      const response = await read(endpoint);
      if (!response) {
        limited = true;
        unavailableLists.add(endpoint.pathname.startsWith(`${courseApi}/modules`) ? "modules" : "files");
        return records.length ? records : null;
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
    links.set(key, canvasMaterialCandidate(material, reason, source, metadata));
  }

  async function verifyMaterial(reference, reason, source) {
    const path = materialPath(reference, target.courseId);
    if (!path) return;
    const key = `${reference.type}:${reference.id}`;
    if (checked.has(key) || links.has(key)) return;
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
    const records = await list(`${courseApi}/modules?include[]=items&include[]=content_details&per_page=25`) ?? [];
    const modules = records.filter((module) => canvasId(module?.id)).sort((first, second) => first.position - second.position)
      .map((module) => {
        const items = Array.isArray(module.items) ? module.items : [];
        const available = canvasResourceAvailable(module, now);
        const named = namedCanvasModule(module.name, topics);
        return { module, items, available, named, current: items.some(isOverviewItem) };
      });
    const needsItems = ({ module, items, available }) => available
      && (module.items_count == null ? !Array.isArray(module.items) : Number(module.items_count) > items.length);
    const pending = modules.filter(needsItems);

    if (pending.length > maxModuleItemLists && !modules.some(({ current, items }) => current
      && (!overview.moduleItemId || items.some((item) => isOverviewItem(item) && canvasId(item.id) === overview.moduleItemId)))) {
      const assetType = target.targetType === "quiz" ? "Quiz" : "Assignment";
      const query = new URLSearchParams({ asset_type: assetType, asset_id: target.targetId });
      const sequence = (await read(`${courseApi}/module_item_sequence?${query}`))?.data;
      if (Array.isArray(sequence?.items)) {
        for (const { current } of sequence.items.filter(Boolean)) {
          const entry = modules.find(({ module }) => canvasId(module.id) === canvasId(current?.module_id));
          if (entry && (isOverviewItem(current) || (current.type === assetType && current.content_id == null))) entry.current = true;
        }
      }
    }

    // Load known matches first when Canvas leaves large modules out of the inline response.
    const priority = ({ named, current }) => 2 * Number(named) + Number(Boolean(current));
    pending.sort((first, second) => priority(second) - priority(first));
    if (pending.length > maxModuleItemLists) limited = true;
    for (const entry of pending.slice(0, maxModuleItemLists)) {
      const { module } = entry;
      entry.items = await list(`${courseApi}/modules/${canvasId(module.id)}/items?include[]=content_details&per_page=50`) ?? entry.items;
      entry.current ||= entry.items.some(isOverviewItem);
    }
    return modules.map((entry) => ({
      ...entry, visibleItems: entry.available ? visibleCanvasModuleItems(entry.module, entry.items, now) : [],
    }));
  }

  async function findCourseFiles() {
    const matches = new Map();
    const { keywords, queries } = courseFileSearchTerms(overview, topics);
    function collect(files, recent) {
      for (const file of files) {
        if (!canvasResourceAvailable(file, now)) continue;
        const id = canvasId(file.id);
        const label = file.display_name ?? file.filename;
        if (!id || typeof label !== "string" || !label.trim() || matches.has(id) || checked.has(`file:${id}`)
          || excludedFiles.has(id)) continue;
        if (recent && !materialFileFormat(file["content-type"], file.filename, label)) continue;
        const names = `${label} ${file.filename ?? ""}`;
        const words = new Set(materialTerms(names).map(({ key }) => key));
        const numbered = [...numberedTopics(names)].some((topic) => topics.has(topic));
        const hits = keywords.filter((word) => words.has(word)).length;
        if (!recent && !numbered && !hits) continue;
        const weight = (numbered ? 3 : 0) + hits;
        matches.set(id, { id, label, file, weight });
      }
    }
    let filesAvailable = true;
    for (const term of queries) {
      const query = new URLSearchParams({ search_term: term, per_page: "25", sort: "name" });
      const files = await list(`${courseApi}/files?${query}`);
      if (!files) {
        filesAvailable = false;
        break;
      }
      collect(files, false);
    }
    if (filesAvailable && matches.size < courseFileSlots) {
      const query = new URLSearchParams({ per_page: "15", sort: "updated_at", order: "desc" });
      for (const type of Object.values(materialFileMimeTypes)) query.append("content_types[]", type);
      const recent = await list(`${courseApi}/files?${query}`, 1);
      if (recent) collect(recent, true);
    }
    const ordered = [...matches.values()].sort((first, second) => second.weight - first.weight);
    let recentCount = 0;
    for (const { id, label, file, weight } of ordered) {
      if (!weight && recentCount++ >= courseFileSlots) {
        limited = true;
        break;
      }
      addMaterial({ type: "file", id, label }, weight ? "Filename matches the overview" : "Recent course file",
        weight ? "filename" : "course-file", file);
    }
  }

  async function scanModuleMaterials(items, budget = maxCanvasMaterials) {
    for (const { reference, reason, source } of items) {
      const key = `${reference.type}:${reference.id}`;
      if (checked.has(key) || links.has(key)) continue;
      if (links.size >= budget) {
        if (budget === maxCanvasMaterials) limited = true;
        return;
      }
      await verifyMaterial(reference, reason, source);
    }
  }

  let incomplete = false;
  try {
    const references = canvasOverviewLinks(target, overview);
    for (const reference of references) {
      if (reference.type !== "module-item") await verifyMaterial(reference, "Linked in the overview", "direct");
    }

    const modules = await loadModules();
    excludedFiles = unavailableModuleFiles(modules);
    const itemsById = new Map(modules.flatMap(({ visibleItems }) => visibleItems).map((item) => [canvasId(item.id), item]));
    for (const reference of references) {
      if (reference.type === "module-item") {
        await verifyMaterial(canvasModuleReference(itemsById.get(reference.id)), "Linked in the overview", "direct");
      }
    }

    const active = modules.find(({ available, items }) => available && overview.moduleItemId
      && items.some((item) => isOverviewItem(item) && canvasId(item.id) === overview.moduleItemId));
    const current = active ? [active] : modules.filter((entry) => entry.current && entry.available);
    const named = modules.filter((entry) => entry.named && entry.available);
    const preferred = new Set([...named, ...current]);
    const neighbors = new Set();
    for (const entry of preferred) {
      const index = modules.indexOf(entry);
      for (const neighbor of [modules[index - 1], modules[index + 1]]) {
        if (neighbor?.available && !preferred.has(neighbor)) neighbors.add(neighbor);
      }
    }
    const referencesIn = (entries, source, reasonFor) => [...entries].flatMap((entry) => {
      const reason = reasonFor(entry);
      return entry.visibleItems.map((item) => canvasModuleReference(item)).filter(Boolean)
        .map((reference) => ({ reference, reason, source }));
    });
    const priorityItems = [
      ...referencesIn(named, "named-module", ({ module }) => `Module named in the overview · ${module.name.trim().slice(0, 100)}`),
      ...referencesIn(current, "same-module", () => "Same module as this overview"),
    ];
    const neighboringItems = referencesIn(neighbors, "neighbor", () => "Neighboring module");
    await scanModuleMaterials(priorityItems, maxCanvasMaterials - courseFileSlots);
    const topical = topicalModuleFiles(modules, preferred, overview);
    const missing = topical.filter(({ reference }) => !checked.has(`file:${reference.id}`));
    if (missing.length > maxTopicalModuleFiles) limited = true;
    await scanModuleMaterials(missing.slice(0, maxTopicalModuleFiles));
    if (links.size < maxCanvasMaterials) await findCourseFiles();
    await scanModuleMaterials([...priorityItems, ...neighboringItems]);
  } catch (error) {
    if (signal.aborted || error instanceof CanvasVerificationError || !links.size) throw error;
    incomplete = true;
  }

  return {
    incomplete,
    candidates: [...links.values()],
    excludedFiles,
    discovery: { limited: limited || incomplete, modulesUnavailable: unavailableLists.has("modules"),
      filesUnavailable: unavailableLists.has("files") },
    result: {
      // A recent file needs a text match before it can appear in results.
      links: [...links.values()].filter(({ source }) => source !== "course-file")
        .map(({ type, id, label, reason }) => ({ type, id, label, reason })),
      scannedAt: Date.now(),
      coverage: limited || incomplete ? "limited" : "complete",
      rankingVersion: "canvas-discovery-2",
    },
  };
}

async function discoverWiderCourseFiles(target, progress, excluded, signal) {
  const path = `/api/v1/courses/${target.courseId}/files`;
  const first = new URL(`${path}?per_page=${widerFilesPageSize}&sort=updated_at&order=desc`, target.origin);
  let { next, pending, visited, seen } = progress ?? { next: first, pending: [], visited: new Set(), seen: new Set() };
  const fileOutcomes = new Map();
  if (!pending.length && next && visited.size < maxWiderFilesPages) {
    const { data, pagination } = await readCanvasApi(target.origin, next, signal);
    if (!Array.isArray(data) || data.length > widerFilesPageSize) throw new Error("Unexpected Canvas Files response.");
    visited = new Set(visited).add(next.href);
    next = nextCanvasPage(pagination, next);
    if (next && visited.has(next.href)) throw new Error("Repeated Canvas Files page.");
    seen = new Set(seen);
    pending = [];
    const now = Date.now();
    for (const file of data) {
      const id = canvasId(file?.id);
      const label = file?.display_name ?? file?.filename;
      if (!id || typeof label !== "string" || !label.trim() || seen.has(id) || excluded.has(id)) continue;
      seen.add(id);
      if (!canvasResourceAvailable(file, now)) {
        fileOutcomes.set(id, "unavailable");
        continue;
      }
      const candidate = canvasMaterialCandidate({ type: "file", id, label }, "Found in course Files", "course-file", file);
      if (canvasFileFormat(candidate)) pending.push(candidate);
      else fileOutcomes.set(id, "unsupported");
    }
  }

  pending = pending.filter(({ id }) => !excluded.has(id));
  return { candidates: pending.slice(0, maxMaterialDownloads), fileOutcomes,
    progress: { next, pending: pending.slice(maxMaterialDownloads), visited, seen } };
}

function widerCourseFilesStatus({ pending, next, visited }) {
  if (pending.length) return "more";
  if (!next) return "end";
  return visited.size < maxWiderFilesPages ? "more" : "limit";
}
