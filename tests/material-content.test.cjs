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
  return runInNewContext(`${scripts}\n({ canvasMaterialDownloadUrl, readCanvasMaterialFile, rankCanvasMaterials, extractCanvasMaterials, maxMaterialDownloadBytes });`, {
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
  assert.deepEqual(Array.from(results, ({ reason }) => reason), ["Document text matches “glycolysis”", "Slide 3 matches “glycolysis”"]);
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

test("PDF reads accept only bounded, same-origin downloads for the requested file", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.4\ntest");
  let requests = 0;
  let cancelled = false;
  const { canvasMaterialDownloadUrl, readCanvasMaterialFile, maxMaterialDownloadBytes } = loadPipeline({ fetch: async (url, options) => {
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
  assert.equal(await readCanvasMaterialFile(target, valid, "pdf", signal), null);
  assert.equal(cancelled, true);
  assert.equal(requests, 2);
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

test("PowerPoint extraction uses the same verified download and commits text with slide attribution", async () => {
  const calls = [];
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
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
  assert.equal(calls[2].details.source.format, "pptx");
  assert.equal(calls[2].details.extraction, extracted);
});
