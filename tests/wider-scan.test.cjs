const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const scripts = ["canvas-routes.js", "canvas-api.js", "material-links.js", "material-limits.js", "material-download.js",
  "canvas-discovery.js", "material-extraction.js", "material-ranking.js", "results-cache.js", "canvas-content.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8")).join("\n");
const origin = "https://example.instructure.com";
const path = "/courses/21/assignments/50";
const filesPath = "/api/v1/courses/21/files";
const profile = "/api/v1/users/self/profile";
const updated = "2026-01-01T00:00:00Z";
const normalLinks = [
  { type: "file", id: "4", label: "Assignment guide", reason: "Linked in the overview" },
  { type: "file", id: "5", label: "Module guide", reason: "Module named in the overview" },
];
const file = (id, fields = {}) => ({ id, filename: `Lecture ${id}.pdf`, "content-type": "application/pdf",
  size: 128, updated_at: updated, ...fields });
const responseJson = (url, data, status = 200, link) => ({ url: url.href, ok: status === 200, status,
  headers: new Headers({ "content-type": "application/json", ...(link && { link }) }), text: async () => JSON.stringify(data) });

function simulateWiderScan({ list, beforeDownload, afterIndex, courseMaterials = [], score } = {}) {
  let saved = { links: normalLinks, scannedAt: 100, coverage: "limited", rankingVersion: "fixture" };
  let user = "1";
  let claim;
  const index = new Map();
  const downloads = [];
  const listings = [];
  const commits = [];
  const actions = [];
  const renders = [];
  const runtime = {
    id: "assignmentpath-test",
    onMessage: { addListener() {} },
    async sendMessage(message) {
      const { action, token, result, source, data, extraction, target } = message;
      if (message.type !== "canvas-results") return;
      actions.push(action);
      function respond(value) { return { ok: true, result: value }; }
      assert.equal(target.userId, "1");
      switch (action) {
        case "open": return respond({ result: saved });
        case "refresh":
          assert.equal(claim, undefined);
          claim = "results-claim";
          return respond({ token: claim, result: saved });
        case "commit":
          assert.equal(token, claim);
          claim = undefined;
          saved = flow.normalize(target, result);
          commits.push(saved);
          return respond(saved);
        case "release":
          assert.equal(token, claim);
          claim = undefined;
          return respond(undefined);
        case "material-open": return respond(index.has(source.id) ? { extracted: index.get(source.id) } : { token: "file-claim" });
        case "material-commit":
          index.set(source.id, extraction);
          afterIndex?.(source.id, (id) => { user = id; });
          return respond(undefined);
        case "material-release": return respond(undefined);
        case "course-index": return respond({ materials: courseMaterials, limited: false });
        case "score-indexed-semantic": return respond(score(message));
        case "extract-document": {
          const id = Buffer.from(data, "base64").toString().split("\n").at(-1);
          return respond(id === "51" ? {
            segments: [{ page: 35, text: "Database joins" }], truncated: true,
            coverage: { total: 75, noText: [8], hidden: 0, timedOut: false },
          } : {
            segments: [{ page: 1, text: "Contact hours" }], truncated: false,
            coverage: { total: 1, noText: [], hidden: 0, timedOut: false },
          });
        }
        default: assert.fail(`Unexpected ${action}`);
      }
    },
  };
  const flow = runInNewContext(`${scripts}\n({
    reset: (panel) => { currentPanel = { path: location.pathname, panel, controller: new AbortController() }; },
    run: (action, query) => runCanvasResults(currentPanel, action, query), cancel: () => cancelWiderCanvasSearch(currentPanel),
    normalize: normalizeResults,
  });`, {
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout, performance, btoa, TextEncoder, TextDecoder,
    location: new URL(path, origin), NodeFilter: { SHOW_TEXT: 4 },
    document: { addEventListener() {}, createElement: () => ({ content: { querySelectorAll: () => [] } }),
      createTreeWalker: () => ({ nextNode: () => null }) },
    navigation: { addEventListener() {} }, window: { addEventListener() {} }, matchMedia: () => ({ addEventListener() {} }),
    chrome: { runtime },
    async fetch(url, options) {
      options.signal?.throwIfAborted();
      assert.equal(url.origin, origin);
      assert.equal(options.credentials, "same-origin");
      if (url.pathname === profile) return responseJson(url, { id: user });
      if (url.pathname === `/api/v1${path}`) return responseJson(url, { id: 50, course_id: 21, name: "Database joins" });
      if (url.pathname === filesPath) {
        listings.push(url.searchParams.get("page") ?? "1");
        return list(url);
      }
      const download = /^\/courses\/21\/files\/(\d+)\/download$/.exec(url.pathname);
      assert.ok(download, `Unexpected request ${url.pathname}`);
      downloads.push(download[1]);
      await beforeDownload?.(download[1], options.signal);
      return { url: url.href, status: 200, ok: true, headers: new Headers({ "content-type": "application/pdf" }),
        body: new Blob([`%PDF-1.4\n${download[1]}`]).stream() };
    },
  });
  function reopen() {
    flow.reset({ heading: { focus() {} }, render: (state, details) => renders.push({ state, details }) });
    return flow.run("open");
  }
  return { ...flow, reopen, downloads, listings, commits, actions, lastRender: () => renders.at(-1), saved: () => saved };
}

test("wider search finishes the current Files page and finds page 35 of an older generic lecture", async () => {
  const scan = simulateWiderScan({ list: (url) => url.searchParams.has("page")
    ? responseJson(url, [file(31), file(51, { filename: "Lecture Archive.pdf" })])
    : responseJson(url, [file(4), file(31), file(32), file(33), file(34), file(35), file(36, { size: 6 * 1024 * 1024 }),
      file(37, { locked_for_user: true }), { id: 38, filename: "Diagram.png" }], 200, `<${filesPath}?page=2>; rel="next"`) });
  await scan.reopen();
  assert.equal(scan.lastRender().details.canSearchMore, true);
  assert.match(scan.lastRender().details.scanGroups[0].lines[0], /Refresh materials/);

  await scan.run("wider");
  assert.equal(scan.lastRender().details.searchFeedback, "No new matches in this batch.");
  assert.equal(scan.lastRender().details.canSearchMore, true);
  assert.deepEqual(scan.downloads, ["31", "32", "33", "34"]);
  assert.deepEqual(scan.listings, ["1"]);
  assert.equal(scan.saved().widerScan.files.unavailable, 1);
  assert.equal(scan.saved().widerScan.files.unsupported, 1);

  await scan.run("wider");
  assert.deepEqual(scan.downloads, ["31", "32", "33", "34", "35"]);
  assert.deepEqual(scan.listings, ["1"]);
  assert.match(scan.lastRender().details.scanGroups.at(-1).lines[0], /1 over the size limit/);

  await scan.run("wider");
  assert.deepEqual(scan.listings, ["1", "2"]);
  assert.deepEqual(scan.downloads, ["31", "32", "33", "34", "35", "51"]);
  assert.deepEqual(Array.from(scan.saved().links, ({ id }) => id), ["4", "5", "51"]);
  assert.match(scan.saved().links.at(-1).reason, /PDF page 35 matches “database joins”/);
  assert.equal(scan.lastRender().details.links.at(-1).href, `${origin}/courses/21/files/51`);
  assert.equal(scan.lastRender().details.links.at(-1).pdfPages[0].fileId, "51");
  assert.match(scan.lastRender().details.scanGroups.at(-1).lines[1], /2 inspected, 1 with no extractable text, 73 skipped/);
  assert.match(scan.lastRender().details.searchFeedback, /end of the course Files listing/);
  assert.equal(scan.lastRender().details.canSearchMore, false);

  await scan.reopen();
  assert.equal(scan.lastRender().details.links.at(-1).pdfPages[0].page, 35);
  assert.match(scan.lastRender().details.scanGroups.at(-1).lines[1], /73 skipped/);
  await scan.run("wider");
  assert.deepEqual(scan.downloads, ["31", "32", "33", "34", "35", "51"]);
  assert.deepEqual(Array.from(scan.saved().links, ({ id }) => id), ["4", "5", "51"]);
});

test("a phrase or acronym reranks indexed types without downloading files or modifying saved results", async () => {
  const scan = simulateWiderScan({ courseMaterials: [
    { link: { type: "file", id: "55", label: "Lecture archive" }, format: "pdf",
      extraction: { segments: [{ page: 35, text: "False positive rate" }] } },
    { link: { type: "file", id: "56", label: "Week 3" }, format: "pptx",
      extraction: { segments: [{ slide: 12, text: "False positive rate" }] } },
    { link: { type: "page", id: "terminology", label: "Terminology" }, format: "page",
      extraction: { segments: [{ text: "Central processing unit and OS scheduling" }] } },
  ] });
  const previous = scan.saved();
  await scan.reopen();
  await scan.run("refine", "FPR");
  const results = scan.lastRender().details;
  assert.deepEqual(Array.from(results.links, ({ label }) => label), ["Lecture archive", "Week 3"]);
  assert.equal(results.links[0].pdfPages[0].page, 35);
  assert.equal(results.links[1].pdfPages.length, 0);
  assert.match(results.links[1].reason, /Slide 12/);
  await scan.run("refine", "OS");
  assert.match(scan.lastRender().details.links[0].href, /\/pages\/terminology$/);
  await scan.run("reset-query");
  assert.deepEqual(Array.from(scan.lastRender().details.links, ({ label }) => label), normalLinks.map(({ label }) => label));
  assert.deepEqual(scan.actions, ["open", "course-index"]);
  assert.deepEqual(scan.downloads, []);
  assert.deepEqual(scan.listings, []);
  assert.equal(scan.saved(), previous);
});

test("weak results offer the optional model and keyword search restores the saved ranking", async () => {
  let calls = 0;
  const scan = simulateWiderScan({ courseMaterials: [{
    link: { type: "file", id: "55", label: "Reading" }, format: "pdf",
    extraction: { segments: [{ page: 35, text: "Combining relational tables" }] },
  }], score({ query, sections }) {
    calls += 1;
    assert.equal(query, "Database joins");
    assert.deepEqual(Array.from(sections), ["Combining relational tables"]);
    return { scores: [0.94] };
  } });
  await scan.reopen();
  const previous = scan.saved();
  assert.equal(scan.lastRender().details.canTrySimilar, true);
  assert.equal(calls, 0);
  await scan.run("similar");
  const hybrid = scan.lastRender().details;
  assert.equal(hybrid.semanticActive, true);
  assert.match(hybrid.links.find(({ label }) => label === "Reading").reason, /PDF page 35 covers related content/);
  await scan.run("keyword");
  assert.equal(scan.lastRender().details.semanticActive, undefined);
  assert.deepEqual(Array.from(scan.lastRender().details.links, ({ label }) => label), normalLinks.map(({ label }) => label));
  assert.equal(calls, 1);
  assert.equal(scan.saved(), previous);
  assert.deepEqual(scan.listings, []);
  assert.deepEqual(scan.downloads, []);
});

test("invalid pagination and an unavailable Files listing leave the saved scan intact", async () => {
  for (const result of [
    (url) => responseJson(url, [], 200, `<${filesPath.replace("/21/", "/22/")}?page=2>; rel=next`),
    (url) => responseJson(url, [], 200, `<${url.href}>; rel=next`),
    (url) => responseJson(url, [], 403),
  ]) {
    const scan = simulateWiderScan({ list: result });
    const previous = scan.saved();
    await scan.reopen();
    await scan.run("wider");
    assert.deepEqual(scan.listings, ["1"]);
    assert.equal(scan.commits.length, 0);
    assert.equal(scan.saved(), previous);
    assert.match(scan.lastRender().details.status, /Showing saved results/);
  }
});

test("canceling an active batch allows it to be retried without losing saved results", async () => {
  let downloading;
  const started = new Promise((resolve) => { downloading = resolve; });
  const scan = simulateWiderScan({ list: (url) => responseJson(url, [file(51)]),
    async beforeDownload(_id, signal) {
      if (scan.downloads.length !== 1) return;
      await new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        downloading();
      });
    },
  });
  const previous = scan.saved();
  await scan.reopen();
  const running = scan.run("wider");
  await started;
  scan.cancel();
  await running;
  assert.equal(scan.saved(), previous);
  assert.equal(scan.commits.length, 0);
  assert.match(scan.lastRender().details.status, /Wider search canceled/);
  await scan.run("wider");
  assert.deepEqual(scan.listings, ["1", "1"]);
  assert.equal(scan.saved().links.at(-1).id, "51");
});

test("a wider search withholds results when the account changes before saving", async () => {
  const scan = simulateWiderScan({ list: (url) => responseJson(url, [file(51)]),
    afterIndex(_id, setUser) { setUser("2"); } });
  const previous = scan.saved();
  await scan.reopen();
  await scan.run("wider");
  assert.equal(scan.commits.length, 0);
  assert.equal(scan.saved(), previous);
  assert.match(scan.lastRender().details.status, /account changed/);
  assert.equal(scan.lastRender().details.links, undefined);
});

test("the wider search reports its listing budget separately from reaching the end", async () => {
  const scan = simulateWiderScan({ list(url) {
    const next = Number(url.searchParams.get("page") ?? 1) + 1;
    return responseJson(url, [], 200, `<${filesPath}?page=${next}>; rel=next`);
  } });
  await scan.reopen();
  for (let page = 1; page <= 8; page += 1) await scan.run("wider");
  assert.equal(scan.listings.length, 8);
  assert.equal(scan.saved().widerScan.state, "limit");
  assert.match(scan.lastRender().details.searchFeedback, /Reached this search’s limit/);
  assert.equal(scan.lastRender().details.canSearchMore, false);
});
