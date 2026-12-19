const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const scripts = ["canvas-routes.js", "canvas-api.js", "material-limits.js", "material-download.js", "canvas-discovery.js", "material-extraction.js", "material-ranking.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8"))
  .join("\n");
const target = { origin: "https://example.instructure.com", userId: "1", courseId: "21" };
const signal = new AbortController().signal;

function loadPipeline(extra = {}) {
  return runInNewContext(`${scripts}\n({ canvasMaterialDownloadUrl, readCanvasMaterialFile, rankCanvasMaterials, pilotRankScore, extractCanvasMaterials, materialExtractionOrder, maxMaterialDownloadBytes, oversizedCanvasMaterial });`, {
    URL, crypto, TextEncoder, TextDecoder, AbortController, btoa, setTimeout, clearTimeout, ...extra,
  });
}

test("ranked PDFs and Pages use their extracted text while direct links always stay visible", () => {
  const { rankCanvasMaterials } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => {
        const text = [{ data: "Compare cellular respiration and glycolysis." }];
        return { nextNode: () => text.shift() };
      },
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const candidates = [
    { type: "file", id: "1", label: "Lecture A", source: "same-module", metadata: {}, reason: "Same module" },
    { type: "file", id: "2", label: "Unit Handout.pdf", source: "same-module", metadata: {}, reason: "Same module" },
    { type: "page", id: "lab", label: "Lab overview", source: "same-module", metadata: {}, reason: "Same module" },
    { type: "file", id: "4", label: "Geography.pdf", source: "neighbor", metadata: {}, reason: "Neighboring module" },
    { type: "page", id: "instructions", label: "Instructions", source: "direct", metadata: {}, reason: "Linked in the overview" },
  ];
  const sections = new Map([
    [candidates[0], [{ page: 1, text: "Latitude, altitude and longitude." }]],
    [candidates[1], [{ page: 1, text: "Course welcome" }, { page: 2, text: "Cellular respiration and glycolysis mechanisms." }]],
    [candidates[2], [{ text: "Glycolysis occurs in cells." }]],
  ]);
  const result = rankCanvasMaterials({ title: "Cellular respiration", description: "<p>Instructions</p>" }, candidates, sections);
  assert.deepEqual(Array.from(result, ({ id }) => id), ["instructions", "2", "lab", "1"]);
  assert.match(result[1].reason, /PDF page 2 matches/);
  assert.match(result[2].reason, /Page text matches/);
  assert.equal(result[3].reason, "Same module");
});

test("the 70/30 pilot adds a semantic-only match and preserves explicit links", () => {
  const { rankCanvasMaterials, pilotRankScore } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  assert.ok(Math.abs(pilotRankScore(0.8, 0.2, true) - 0.62) < 1e-10);
  assert.equal(pilotRankScore(0.8, 0.2, false), 0.8);
  const direct = { type: "file", id: "5", source: "direct", label: "Handout.pdf", reason: "Linked in the overview", metadata: {} };
  const related = { ...direct, id: "6", source: "course-file", label: "Lecture.pdf", reason: "Course file" };
  const unrelated = { ...related, id: "7" };
  const slide = { page: 31, text: "Overfitting harms generalization." };
  const other = { page: 5, text: "Database indexes speed retrieval." };
  const overview = { title: "Why training accuracy can exceed performance on unfamiliar examples", description: "" };
  const candidates = [unrelated, related, direct];
  const texts = new Map([[related, [slide]], [unrelated, [other]]]);
  assert.deepEqual(Array.from(rankCanvasMaterials(overview, candidates, texts), ({ id }) => id), ["5"]);
  const hybrid = rankCanvasMaterials(overview, candidates, texts, new Map(), new Map([[slide, 0.65], [other, 0.15]]));
  assert.deepEqual(Array.from(hybrid, ({ id }) => id), ["5", "6"]);
  assert.equal(hybrid[1].reason, "PDF page 31 covers related content");
});

test("ranked Office documents explain text matches with slide numbers when available", () => {
  const { rankCanvasMaterials } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const word = { type: "file", id: "5", label: "Workshop.docx", source: "neighbor", metadata: {}, reason: "Neighboring module" };
  const deck = { type: "file", id: "6", label: "Lesson.pptx", source: "neighbor", metadata: {}, reason: "Neighboring module" };
  const results = rankCanvasMaterials({ title: "Glycolysis", description: "" }, [word, deck], new Map([
    [word, [{ text: "Glycolysis" }]], [deck, [{ slide: 3, text: "Glycolysis" }]],
  ]));
  assert.deepEqual(Array.from(results, ({ reason }) => reason), ["Slide 3 matches “glycolysis”", "Document text matches “glycolysis”"]);
});

test("ranks long lectures by their strongest location and groups three adjacent matches", () => {
  const { rankCanvasMaterials } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const lecture = { type: "file", id: "7", label: "Module 3 Lecture.pptx", source: "same-module", metadata: {}, reason: "Same module" };
  const weaker = { ...lecture, id: "8", label: "Other lecture.pptx" };
  const sections = Array.from({ length: 40 }, (_, i) => ({
    slide: i + 1,
    text: i >= 34 && i <= 36 ? "Database joins" : "Astronomy observations telescope orbit spectra",
  }));
  const texts = new Map([
    [lecture, sections], [weaker, [{ slide: 4, text: "Joins and international economics" }]],
  ]);
  const coverage = new Map([[lecture, {
    total: 65, inspected: 42, noText: [41, 42], timedOut: false, unit: "slide",
  }]]);
  const results = rankCanvasMaterials({ title: "Database joins", description: "" }, [weaker, lecture], texts, coverage);
  assert.equal(results[0].id, "7");
  assert.match(results[0].reason, /Slides 35–37 match “database joins”/);
  assert.match(results[0].reason, /Checked 42 of 65 slides\. No extractable text on slides 41–42/);
  const other = rankCanvasMaterials({ title: "Astronomy telescope", description: "" }, [lecture], texts);
  assert.match(other[0].reason, /Slides 1–3 match/);
});

test("generic instructions alone do not rank a nearby Office document", () => {
  const { rankCanvasMaterials } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => {
        const nodes = [{ data: "Include multiple answers and notes." }];
        return { nextNode: () => nodes.shift() };
      },
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const word = { type: "file", id: "5", label: "Workshop.docx", source: "neighbor", metadata: {}, reason: "Neighboring module" };
  const deck = { type: "file", id: "6", label: "Lesson.pptx", source: "neighbor", metadata: {}, reason: "Neighboring module" };
  const links = rankCanvasMaterials({ title: "Glycolysis (Multiple Steps)", description: "" }, [word, deck], new Map([
    [word, [{ text: "Include multiple answers and notes." }]],
    [deck, [{ slide: 3, text: "Glycolysis" }]],
  ]));
  assert.deepEqual(Array.from(links, ({ id, reason }) => [id, reason]), [["6", "Slide 3 matches “glycolysis”"]]);
});

test("lecture pages match related word forms and aliases with an exact match ranked first", () => {
  const { rankCanvasMaterials } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const lecture = { type: "file", id: "8", label: "Lecture.pdf", source: "topic-module", metadata: {},
    reason: "Module file title matches the assignment topic" };
  const sections = [{ page: 35, text: "Clustering with K Means" }, { page: 40, text: "False positive rate" }];
  const texts = new Map([[lecture, sections]]);
  const cluster = rankCanvasMaterials({ title: "Clusters and Kmeans", description: "" }, [lecture], texts);
  assert.match(cluster[0].reason, /PDF page 35 matches/);
  const alias = rankCanvasMaterials({ title: "FPR", description: "" }, [lecture], texts);
  assert.match(alias[0].reason, /PDF page 40 matches “false positive rate”/);

  const exact = { ...lecture, id: "9" };
  texts.set(lecture, [{ page: 35, text: "Clustering" }]);
  texts.set(exact, [{ page: 2, text: "Clusters" }]);
  const ordered = rankCanvasMaterials({ title: "Clusters", description: "" }, [lecture, exact], texts);
  assert.deepEqual(Array.from(ordered, ({ id }) => id), ["9", "8"]);
});

test("direct, named-module and current-module results take priority over off-module text matches", () => {
  const { rankCanvasMaterials } = loadPipeline({
    document: {
      createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const file = (id, source, label, reason) => ({ type: "file", id, source, label, reason, metadata: {} });
  const named = file("1", "named-module", "Examples.docx", "In Module 3, named in the overview title");
  const current = file("2", "same-module", "Lecture.pdf", "Same module as this overview");
  const loose = file("3", "filename", "Glycolysis.pdf", "Filename matches the overview");
  const recent = file("4", "course-file", "redo.pdf", "Recent course file");
  const unrelated = file("5", "course-file", "unknown.pdf", "Recent course file");
  const direct = file("6", "direct", "Reference.pdf", "Linked in the overview");
  const result = rankCanvasMaterials({ title: "Module 3: Glycolysis", description: "" }, [
    loose, unrelated, recent, current, named, direct,
  ], new Map([
    [loose, [{ page: 1, text: "Glycolysis" }]], [recent, [{ page: 2, text: "Glycolysis" }]],
    [unrelated, [{ page: 1, text: "Database administration" }]],
  ]));
  assert.deepEqual(Array.from(result, ({ id }) => id), ["6", "1", "2", "3", "4"]);
  assert.match(result.at(-1).reason, /PDF page 2 matches/);
});

test("a course file can be extracted when modules fill the download budget", () => {
  const { materialExtractionOrder } = loadPipeline();
  const moduleFiles = Array.from({ length: 5 }, (_, index) => ({
    type: "file", id: String(index + 1), label: `Lecture ${index + 1}.pdf`, source: "same-module", metadata: {},
  }));
  const courseFile = { type: "file", id: "10", label: "reading-final.pdf", source: "course-file", metadata: {} };
  const ordered = materialExtractionOrder(target, [...moduleFiles, courseFile]);
  assert.deepEqual(Array.from(ordered, ({ id }) => id), ["1", "2", "3", "10", "4", "5"]);
});

test("PDF reads accept only bounded, same-origin downloads for the requested file", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.4\ntest");
  let requests = 0;
  let cancelled = false;
  const { canvasMaterialDownloadUrl, readCanvasMaterialFile, maxMaterialDownloadBytes, oversizedCanvasMaterial } = loadPipeline({ fetch: async (url, options) => {
    requests += 1;
    assert.equal(url.href, `${target.origin}/files/11/download?download_frd=1`);
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "manual");
    const body = new ReadableStream({
      start(controller) {
        if (requests === 1) {
          controller.enqueue(bytes);
          controller.close();
        } else if (requests === 2) {
          controller.enqueue(new Uint8Array(maxMaterialDownloadBytes + 1));
        }
      },
      cancel() { cancelled = true; },
    });
    return { url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/pdf" }), body };
  } });
  const valid = { id: "11", metadata: { downloadUrl: "/files/11/download?download_frd=1" } };
  assert.equal(canvasMaterialDownloadUrl(target, { id: "11", metadata: { downloadUrl: "/files/12/download" } }), null);
  assert.equal(await readCanvasMaterialFile(target, { id: "11", metadata: { downloadUrl: "https://storage.example/files/11/download" } }, "pdf", signal), null);
  assert.equal(await readCanvasMaterialFile(target, { id: "11", metadata: { size: maxMaterialDownloadBytes + 1 } }, "pdf", signal), null);
  assert.deepEqual(Array.from(await readCanvasMaterialFile(target, valid, "pdf", signal)), Array.from(bytes));
  assert.equal(await readCanvasMaterialFile(target, valid, "pdf", signal), oversizedCanvasMaterial);
  assert.equal(cancelled, true);
  assert.equal(requests, 2);
});

test("a redirected download resolves through the current Canvas site's file API", async () => {
  const site = { ...target, origin: "https://another.instructure.com" };
  const signedUrl = "https://inst-fs-iad-prod.inscloudgate.net/files/12345678-aaaa-bbbb-cccc-123456789abc/guide.pdf?token=fixture";
  const requests = [];
  const extracted = { segments: [{ page: 7, text: "Chart design" }], truncated: false };
  const { extractCanvasMaterials } = loadPipeline({
    async fetch(url, options) {
      assert.equal(url.origin, site.origin);
      assert.equal(options.credentials, "same-origin");
      requests.push(url.pathname);
      if (url.pathname.endsWith("/download")) return { type: "opaqueredirect" };
      const data = url.pathname.endsWith("/public_url") ? { public_url: signedUrl } : { id: site.userId };
      return { url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify(data) };
    },
    async messageResultsCache(current, action, details) {
      assert.equal(current, site);
      assert.equal(action, "extract-hosted-document");
      assert.equal(details.url, signedUrl);
      return { extracted };
    },
  });
  const candidate = { type: "file", id: "11", label: "Guide.pdf", metadata: {} };
  const { texts, limited } = await extractCanvasMaterials(site, [candidate], "scan-test", signal);
  assert.equal(texts.get(candidate), extracted.segments);
  assert.equal(limited, false);
  assert.deepEqual(requests, ["/courses/21/files/11/download", "/api/v1/files/11/public_url", "/api/v1/users/self/profile"]);
});

test("an initial scan distinguishes files left for later from file failures and limits", async () => {
  const extraction = { segments: [{ page: 1, text: "Course content" }], truncated: false,
    coverage: { total: 1, noText: [], hidden: 0, timedOut: false } };
  const { extractCanvasMaterials } = loadPipeline({
    async fetch(url) {
      if (url.pathname === "/api/v1/users/self/profile") return {
        url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify({ id: target.userId }),
      };
      const blocked = url.pathname.endsWith("/2/download");
      const invalid = url.pathname.endsWith("/3/download");
      return { url: url.href, ok: !blocked, status: blocked ? 403 : 200,
        headers: new Headers({ "content-type": "application/pdf" }),
        body: new Blob([invalid ? "Invalid document" : "%PDF-1.4"]).stream() };
    },
    async messageResultsCache(_target, action) {
      assert.equal(action, "extract-document");
      return extraction;
    },
  });
  const candidates = Array.from({ length: 7 }, (_, index) => ({ type: "file", id: String(index + 1),
    label: index === 6 ? "Diagram.png" : "Lecture.pdf", metadata: index === 5 ? { size: 6 * 1024 * 1024 } : {} }));
  const { fileOutcomes, limited } = await extractCanvasMaterials(target, candidates, "scan-test", signal);
  assert.equal(limited, true);
  assert.deepEqual(Array.from(fileOutcomes.values()), ["read", "unavailable", "failed", "read", "deferred", "oversized", "unsupported"]);
});

test("an unchanged indexed PDF reuses its text without a download or parser call", async () => {
  const calls = [];
  const indexed = { segments: [{ page: 3, text: "Cellular respiration" }], truncated: false };
  const { extractCanvasMaterials } = loadPipeline({
    fetch() { assert.fail("A cache hit must not download the PDF."); },
    async messageResultsCache(_target, action, details) {
      calls.push({ action, details });
      assert.equal(action, "material-open");
      return { extracted: indexed };
    },
  });
  const candidate = { type: "file", id: "11", label: "Guide.pdf", metadata: { updatedAt: "2026-11-01T00:00:00Z", size: 1024 } };
  const { texts, limited } = await extractCanvasMaterials(target, [candidate], "scan-test", signal);
  assert.equal(texts.get(candidate), indexed.segments);
  assert.equal(limited, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].details.source.version, "2026-11-01T00:00:00Z:1024");
  assert.equal(calls[0].details.source.format, "pdf");
});

test("a PowerPoint over five MiB reaches the parser and commits text with slide attribution", async () => {
  const calls = [];
  const bytes = new Uint8Array(6 * 1024 * 1024);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  const extracted = { segments: [{ slide: 3, text: "Cellular respiration" }], truncated: false };
  const { extractCanvasMaterials } = loadPipeline({
    async fetch(url, options) {
      if (url.pathname === "/api/v1/users/self/profile") return {
        url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify({ id: target.userId }),
      };
      assert.equal(url.href, `${target.origin}/courses/21/files/11/download`);
      assert.equal(options.credentials, "same-origin");
      return { url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/zip" }),
        body: new Blob([bytes]).stream() };
    },
    async messageResultsCache(_target, action, details) {
      calls.push({ action, details });
      if (action === "material-open") return { token: "content-claim" };
      if (action === "extract-document") return extracted;
    },
  });
  const candidate = { type: "file", id: "11", label: "Guide", metadata: {
    filename: "deck.pptx", updatedAt: "2026-11-01T00:00:00Z", size: bytes.length,
  } };
  const { texts } = await extractCanvasMaterials(target, [candidate], "scan-test", signal);
  assert.equal(texts.get(candidate), extracted.segments);
  assert.deepEqual(calls.map(({ action }) => action), ["material-open", "extract-document", "material-commit"]);
  assert.equal(calls[1].details.format, "pptx");
  assert.equal(Buffer.from(calls[1].details.data, "base64").length, bytes.length);
  assert.equal(calls[2].details.source.format, "pptx");
  assert.equal(calls[2].details.extraction, extracted);
});

test("a lecture that reaches the parsing time limit ranks recovered pages and releases its index claim", async () => {
  const calls = [];
  const extraction = { segments: [{ page: 1, text: "Database joins" }], truncated: true,
    coverage: { total: 40, noText: [2], hidden: 0, timedOut: true } };
  const { extractCanvasMaterials } = loadPipeline({
    async fetch(url) {
      if (url.pathname === "/api/v1/users/self/profile") return {
        url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify({ id: target.userId }),
      };
      return { url: url.href, ok: true, status: 200, headers: new Headers({ "content-type": "application/pdf" }),
        body: new Blob(["%PDF-1.4"]).stream() };
    },
    async messageResultsCache(_target, action) {
      calls.push(action);
      if (action === "material-open") return { token: "lecture-claim" };
      if (action === "extract-document") return extraction;
    },
  });
  const candidate = { type: "file", id: "11", label: "Lecture.pdf", metadata: {
    updatedAt: "2026-11-01T00:00:00Z", size: 64,
  } };
  const result = await extractCanvasMaterials(target, [candidate], "scan", signal);
  assert.equal(result.limited, true);
  assert.equal(result.texts.get(candidate), extraction.segments);
  assert.equal(result.lectureCoverage.get(candidate).inspected, 2);
  assert.deepEqual(calls, ["material-open", "extract-document", "material-release"]);
});
