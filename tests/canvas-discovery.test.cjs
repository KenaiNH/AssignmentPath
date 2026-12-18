const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const scripts = ["canvas-routes.js", "canvas-api.js", "material-links.js", "canvas-discovery.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8"))
  .join("\n");
const target = {
  origin: "https://example.instructure.com", userId: "1", courseId: "21", targetType: "assignment", targetId: "50",
};
const overview = { path: "/courses/21/assignments/50", assignmentId: "50", title: "Photosynthesis assignment" };
const course = "/api/v1/courses/21";

function simulateDiscovery(hrefs, reply) {
  const calls = [];
  const discover = runInNewContext(`${scripts}\ndiscoverCanvasMaterials;`, {
    URL, URLSearchParams, setTimeout, clearTimeout,
    document: {
      createElement(tag) {
        assert.equal(tag, "template");
        return { content: { querySelectorAll: () => hrefs.map((href) => ({ getAttribute: () => href })) } };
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
  return { calls, run: () => discover(target, overview, new AbortController().signal) };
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
      default: throw new Error(`Unexpected request: ${url}`);
    }
  });

  const { result, incomplete } = await run();
  assert.equal(incomplete, false);
  assert.equal(result.coverage, "complete");
  assert.deepEqual(Array.from(result.links, ({ id }) => id), ["11", "café-guide", "12", "lesson", "19"]);
  assert.deepEqual({ ...result.links[0] }, { type: "file", id: "11", label: "Direct file", reason: "Linked in the overview" });
  assert.equal(result.links.at(-2).reason, "Same module as this overview");
  assert.equal(result.links.at(-1).reason, "Neighboring module");
  assert.equal(calls.filter((url) => url.pathname === `${course}/files/11`).length, 1);
  assert.equal(calls.some((url) => url.searchParams.has("verifier") || url.pathname.endsWith("/take")), false);
});

test("uses a bounded title-file search when Modules are unavailable and skips inaccessible matches", async () => {
  const { calls, run } = simulateDiscovery([], (url) => {
    if (url.pathname === `${course}/modules`) return { status: 403 };
    assert.equal(url.pathname, `${course}/files`);
    assert.equal(url.searchParams.get("search_term"), "photosynthesis");
    return { json: [
      { id: 11, display_name: "Photosynthesis Study Guide.pdf" },
      { id: 12, display_name: "Photosynthesis (restricted)", hidden_for_user: true },
      { id: 13, display_name: "Photosynthesis (upcoming)", unlock_at: "2099-01-01" },
      { id: 14, display_name: "Unrelated.pdf" },
    ] };
  });
  const { result, incomplete } = await run();
  assert.equal(incomplete, false);
  assert.equal(result.coverage, "limited");
  assert.deepEqual(Array.from(result.links, ({ id }) => id), ["11"]);
  assert.equal(calls.length, 2);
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
