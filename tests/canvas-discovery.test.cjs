const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const scripts = ["canvas-routes.js", "canvas-api.js", "material-links.js", "material-limits.js",
  "canvas-discovery.js", "material-extraction.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8"))
  .join("\n");
const target = {
  origin: "https://example.instructure.com", userId: "1", courseId: "21", targetType: "assignment", targetId: "50",
};
const overview = { path: "/courses/21/assignments/50", assignmentId: "50", title: "Photosynthesis assignment" };
const course = "/api/v1/courses/21";

function simulateDiscovery(hrefs, reply, assignment = overview) {
  const calls = [];
  const discover = runInNewContext(`${scripts}\ndiscoverCanvasMaterials;`, {
    URL, URLSearchParams, setTimeout, clearTimeout,
    NodeFilter: { SHOW_TEXT: 4 },
    document: {
      createElement(tag) {
        assert.equal(tag, "template");
        return { content: { querySelectorAll: (selector) => selector === "a[href]"
          ? hrefs.map((href) => ({ getAttribute: () => href })) : [] } };
      },
      createTreeWalker() {
        const text = assignment.description?.replace(/<[^>]+>/g, " ");
        const nodes = text ? [{ data: text }] : [];
        return { nextNode: () => nodes.shift() };
      },
    },
    async fetch(url, options) {
      assert.equal(url.origin, target.origin);
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.redirect, "manual");
      calls.push(url);
      const { json, status = 200, headers } = reply(url, calls);
      return {
        status, url: url.href, ok: status === 200, redirected: false,
        headers: new Headers({ "content-type": "application/json", ...headers }),
        text: async () => JSON.stringify(json),
      };
    },
  });
  return { calls, run: () => discover(target, assignment, new AbortController().signal) };
}

test("discovers direct links, module materials and neighboring files in priority order", async () => {
  const { calls, run } = simulateDiscovery([
    "/courses/21/files/11/download?verifier=temporary", "../pages/caf%C3%A9-guide", "/courses/21/modules/items/62",
    "https://other.instructure.com/courses/21/files/13", "/courses/22/files/13", "/courses/21/quizzes/42/take",
    "/courses/21/files/18/preview",
  ], (url) => {
    switch (url.pathname) {
      case `${course}/files/11`: return { json: { id: "11", display_name: "Direct file", url: "https://download.example/signed" } };
      case `${course}/pages/caf%C3%A9-guide`: return { json: { page_id: 17, url: "café-guide", title: "Guide" } };
      case `${course}/files/18`: return { status: 403 };
      case `${course}/modules`:
        if (url.searchParams.get("page") === "opaque,2") {
          return { json: [{ id: 2, position: 2, items: [{ type: "File", id: 76, content_id: 19 }] }] };
        }
        return {
          json: [{ id: 1, position: 1, items_count: 4 }],
          headers: { link: `<${target.origin}${course}/modules?page=opaque,2>; rel="next"` },
        };
      case `${course}/modules/1/items`:
        return { json: [
          { type: "Assignment", id: 61, content_id: 50, position: 1, content_details: { locked_for_user: true } },
          { type: "File", id: 62, content_id: 12, position: 2 },
          { type: "File", id: 63, content_id: 11, position: 3 },
          { type: "File", id: 64, content_id: 16, position: 4, content_details: { locked_for_user: true } },
          { type: "Page", id: 65, page_url: "lesson", position: 5 },
        ] };
      case `${course}/files/12`: return { json: { id: 12, display_name: "Module-linked file" } };
      case `${course}/pages/lesson`: return { json: { page_id: 72, url: "lesson", title: "Lesson" } };
      case `${course}/files/19`: return { json: { id: 19, display_name: "Next module" } };
      case `${course}/files`:
        return { json: url.searchParams.has("search_term") ? [
          { id: 16, display_name: "Photosynthesis (locked module item).pdf" },
          { id: 20, display_name: "Photosynthesis Handout.docx" },
        ] : [] };
      default: throw new Error(`Unexpected request: ${url}`);
    }
  });

  const { result, incomplete } = await run();
  assert.equal(incomplete, false);
  assert.equal(result.coverage, "complete");
  assert.deepEqual(Array.from(result.links, ({ id }) => id), ["11", "café-guide", "12", "lesson", "20", "19"]);
  assert.deepEqual({ ...result.links[0] }, { type: "file", id: "11", label: "Direct file", reason: "Linked in the overview" });
  assert.equal(result.links[3].reason, "Same module as this overview");
  assert.equal(result.links[4].reason, "Filename matches the overview");
  assert.equal(result.links.at(-1).reason, "Neighboring module");
  assert.equal(calls.filter((url) => url.pathname === `${course}/files/11`).length, 1);
  assert.equal(calls.some((url) => url.searchParams.has("verifier") || url.pathname.endsWith("/take")), false);
});

test("uses a bounded title-file search when Modules are unavailable and skips inaccessible matches", async () => {
  const { calls, run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { status: 403 };
    assert.equal(url.pathname, `${course}/files`);
    if (!url.searchParams.has("search_term")) {
      assert.equal(url.searchParams.get("sort"), "updated_at");
      assert.equal(url.searchParams.get("order"), "desc");
      assert.ok(url.searchParams.getAll("content_types[]").includes("application/pdf"));
      return { json: [{ id: 15, display_name: "reading-final.pdf" }, { id: 16, display_name: "logo.png" }] };
    }
    assert.equal(url.searchParams.get("search_term"), "photosynthesis");
    return { json: [
      { id: 11, display_name: "Photosynthesis Study Guide.pdf" },
      { id: 12, display_name: "Photosynthesis (restricted)", hidden_for_user: true },
      { id: 13, display_name: "Photosynthesis (upcoming)", unlock_at: "2099-01-01" },
      { id: 14, display_name: "Unrelated.pdf" },
    ] };
  });
  const { result, incomplete, candidates } = await run();
  assert.equal(incomplete, false);
  assert.equal(result.coverage, "limited");
  assert.deepEqual(Array.from(result.links, ({ id }) => id), ["11"]);
  assert.deepEqual(Array.from(candidates, ({ id }) => id), ["11", "15"]);
  assert.equal(candidates[1].source, "course-file");
  assert.equal(calls.length, 3);
});

test("uses assignment instructions to search Files when the title is generic", async () => {
  const { calls, run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { json: [] };
    if (url.searchParams.get("search_term") === "glycolysis") {
      return { json: [{ id: 35, display_name: "Reference material.pdf", filename: "glycolysis-handout.pdf" }] };
    }
    return { json: [] };
  }, { ...overview, title: "Lab 3", description: "<p>Compare glycolysis with respiration. Describe glycolysis.</p>" });
  const { candidates } = await run();
  assert.equal(calls[1].searchParams.get("search_term"), "glycolysis");
  assert.deepEqual(Array.from(candidates, ({ id }) => id), ["35"]);
});

test("finds a lecture with different word forms in a distant module when Files is unavailable", async () => {
  const { calls, run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { json: [
      { id: 1, position: 1, name: "Lecture material", items: [
        { type: "File", content_id: 41, title: "Introduction to Clustering and K-Means.pdf" },
        { type: "File", content_id: 42, title: "Clustering solutions.pdf", locked_for_user: true },
        { type: "File", content_id: 43, title: "Security Events.pdf" },
        { type: "File", content_id: 44, title: "Incident Response.pdf" },
      ] },
      { id: 2, position: 2, name: "Policy", items: [] },
      { id: 3, position: 3, name: "Assignments", items: [
        { type: "Assignment", content_id: 50, id: 120 },
      ] },
    ] };
    if (url.pathname === `${course}/files/41`) return { json: {
      id: 41, display_name: "Introduction to Clustering and K-Means.pdf", "content-type": "application/pdf",
    } };
    if (url.pathname === `${course}/files`) return { status: 403 };
    throw new Error(`Unexpected request: ${url}`);
  }, {
    ...overview, title: "Homework 6 – Are These Security Events Really Clusters?",
    description: "Read the incident response scenario. In your response, summarize the incident.",
  });
  const { candidates } = await run();
  assert.deepEqual(Array.from(candidates, ({ id, source }) => [id, source]), [["41", "topic-module"]]);
  assert.equal(calls.filter((url) => url.pathname === `${course}/files`).length, 1);
});

test("recognizes a named module by its number even when the overview is in another module", async () => {
  const { calls, run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { json: [
      { id: 1, position: 1, name: "Assignments", items: [
        { type: "Assignment", content_id: 50, id: 120 }, { type: "File", content_id: 8 },
      ] },
      ...[2, 3, 4, 5].map((id) => ({ id, position: id, name: `Topic ${id}`, items_count: 1 })),
      { id: 6, position: 6, name: "Module 40", items: [{ type: "File", content_id: 40 }] },
      { id: 7, position: 7, name: "04 — Systems", items_count: 1 },
    ] };
    if (url.pathname === `${course}/modules/7/items`) return { json: [{ type: "File", content_id: 7 }] };
    if (url.pathname.endsWith("/items") || url.pathname === `${course}/files`) return { json: [] };
    const id = url.pathname.split("/").at(-1);
    return { json: { id, display_name: `Handout ${id}.pdf` } };
  }, { ...overview, title: "Module #4 Photosynthesis" });
  const { candidates } = await run();
  assert.equal(calls[1].pathname, `${course}/modules/7/items`);
  assert.deepEqual(Array.from(candidates, ({ id, source }) => [id, source]),
    [["7", "named-module"], ["8", "same-module"], ["40", "neighbor"]]);
});

test("locates the assignment's module when Canvas omits large inline item lists", async () => {
  const { calls, run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { json: [
      ...[1, 2, 3, 4, 5, 6].map((id) => ({ id, position: id, items_count: 2, name: `Topic ${id}` })),
    ] };
    if (url.pathname === `${course}/module_item_sequence`) {
      assert.equal(url.searchParams.get("asset_type"), "Assignment");
      assert.equal(url.searchParams.get("asset_id"), "50");
      return { json: { items: [{ current: { type: "Assignment", module_id: 6, id: 80 } }] } };
    }
    if (url.pathname === `${course}/modules/6/items`) return { json: [
      { type: "Assignment", content_id: 50, id: 80 }, { type: "File", content_id: 10 },
    ] };
    if (url.pathname === `${course}/files/10`) return { json: { id: 10, display_name: "Reading.pdf" } };
    return { json: [] };
  });
  const { candidates, incomplete } = await run();
  assert.equal(incomplete, false);
  assert.equal(calls[2].pathname, `${course}/modules/6/items`);
  assert.equal(candidates[0].source, "same-module");
});

test("prioritizes the module used to open an assignment listed in several modules", async () => {
  const { run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { json: [
      { id: 1, position: 1, items: [{ type: "Assignment", content_id: 50, id: 100 }, { type: "File", content_id: 20 }] },
      { id: 2, position: 2, items: [{ type: "Assignment", content_id: 50, id: 200 }, { type: "File", content_id: 21 }] },
    ] };
    if (url.pathname === `${course}/files`) return { json: [] };
    const id = url.pathname.split("/").at(-1);
    return { json: { id, display_name: `Handout ${id}.pdf` } };
  }, { ...overview, moduleItemId: "200" });
  const { candidates } = await run();
  assert.deepEqual(Array.from(candidates, ({ id, source }) => [id, source]), [["21", "same-module"], ["20", "neighbor"]]);
});

test("retries a short Canvas rate limit once and reports disallowed pagination as incomplete", async () => {
  let attempt = 0;
  const { calls, run } = simulateDiscovery(["/courses/21/files/11"], (url) => {
    if (url.pathname === `${course}/files/11`) {
      attempt += 1;
      return attempt === 1 ? { status: 429, headers: { "retry-after": "0" } }
        : { json: { id: 11, display_name: "Linked file" } };
    }
    return { json: [], headers: { link: "<https://other.instructure.com/api/v1/courses/21/modules?page=2>; rel=next" } };
  });
  const { result, incomplete } = await run();
  assert.equal(attempt, 2);
  assert.equal(incomplete, true);
  assert.equal(result.coverage, "limited");
  assert.deepEqual(Array.from(result.links, ({ id }) => id), ["11"]);
  assert.equal(calls.length, 3);
});

test("caps material checks and keeps deterministic direct link order", async () => {
  const hrefs = Array.from({ length: 24 }, (_, index) => `/courses/21/files/${index + 1}`);
  const { calls, run } = simulateDiscovery(hrefs, (url) => {
    const id = url.pathname.split("/").at(-1);
    return /^\d+$/.test(id) ? { json: { id, display_name: `File ${id}` } } : { json: [] };
  });
  const { result } = await run();
  assert.equal(result.coverage, "limited");
  assert.deepEqual(Array.from(result.links, ({ id }) => id), hrefs.slice(0, 20).map((href) => href.split("/").at(-1)));
  assert.equal(calls.filter((url) => /\/files\/\d+$/.test(url.pathname)).length, 20);
});
