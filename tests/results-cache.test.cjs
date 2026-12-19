const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const scripts = ["canvas-routes.js", "material-links.js", "material-limits.js", "results-cache.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8"))
  .join("\n");
const { verifiedResultsTarget, materialPath, normalizeResults } = runInNewContext(
  `${scripts}\n({ verifiedResultsTarget, materialPath, normalizeResults });`, { URL },
);
const target = {
  origin: "https://example.instructure.com", userId: "2", courseId: "21", targetType: "assignment", targetId: "50",
};

test("bounds cache access to the verified sender's Canvas overview", () => {
  const assignment = new URL("/courses/21/assignments/50", target.origin);
  const quiz = new URL("/courses/21/quizzes/90", target.origin);
  const alias = { ...target, targetType: "quiz", targetId: "90" };
  assert.deepEqual({ ...verifiedResultsTarget(assignment, target) }, target);
  assert.deepEqual(verifiedResultsTarget(assignment, alias), verifiedResultsTarget(quiz, alias));
  assert.equal(verifiedResultsTarget(quiz, target), null);
  assert.equal(verifiedResultsTarget(quiz, { ...alias, targetId: "49" }), null);
  for (const fields of [
    { targetId: "51" }, { origin: "https://other.instructure.com" }, { courseId: "22" }, { userId: null },
  ]) {
    assert.equal(verifiedResultsTarget(assignment, { ...target, ...fields }), null);
  }
  assert.equal(verifiedResultsTarget(new URL(`${quiz.href}/take`), alias), null);
});

test("stores stable resource identifiers and strips extra data from material records", () => {
  const material = { type: "file", id: "22", label: "Lecture slides", reason: "Same module" };
  const result = normalizeResults(target, {
    links: [{ ...material, href: "https://download.example/file?verifier=secret" }],
    scannedAt: 100,
    coverage: "complete",
    rankingVersion: "test-1",
  });
  assert.deepEqual({ ...result.links[0] }, material);
  assert.equal(materialPath(result.links[0], target.courseId), "/courses/21/files/22");
  assert.equal(materialPath({ type: "page", id: "course-guide" }, target.courseId), "/courses/21/pages/course-guide");
  assert.equal(materialPath({ type: "page", id: "guide?verifier=secret" }, target.courseId), null);
  assert.equal(materialPath({ type: "page", id: ".." }, target.courseId), null);
  assert.equal(materialPath({ type: "file", id: "https://download.example/file" }, target.courseId), null);
});

function mockCanvasResultsFlow({ verifyTarget, sendMessage, discover, userId, extract, sendClick, rank, search = "" }) {
  const content = readFileSync(join(__dirname, "..", "extension", "canvas-content.js"), "utf8");
  const path = "/courses/21/assignments/50";
  const calls = [];
  const renders = [];
  const events = new Map();
  let removed = false;
  class TestAnchor {
    href = `${target.origin}${path}${search}`;
    hasAttribute(name) { return name === "href"; }
    getAttribute() { return "_self"; }
  }
  const runtime = {
    id: "test-extension",
    getURL: (path) => `chrome-extension://test-extension/${path}`,
    onMessage: { addListener: (listener) => events.set("runtime-message", listener) },
    sendMessage(message) {
      if (message.type === "canvas-click" && sendClick) return sendClick(message);
      if (message.type !== "canvas-results") return Promise.resolve();
      calls.push(message);
      return Promise.resolve(sendMessage(message));
    },
  };
  const flow = runInNewContext(`${scripts}\n${content}\n({
    run: (action) => runCanvasResults(currentPanel, action),
    setPanel: (request) => { currentPanel = request; },
    mountWith: (mount) => { mountCanvasPanel = mount; },
    close: closeCanvasPanel,
    stopped: () => canvasListeners.signal.aborted,
  });`, {
    URL, AbortController, setTimeout, clearTimeout, performance,
    location: { href: `${target.origin}${path}${search}`, origin: target.origin },
    document: { addEventListener: (name, listener) => events.set(name, listener) },
    HTMLAnchorElement: TestAnchor,
    window: { addEventListener() {} },
    navigation: { addEventListener() {} },
    matchMedia: () => ({ addEventListener() {} }),
    canvasAccessMessage: "Access error",
    CanvasVerificationError: class extends Error {},
    canvasDiscoveryTimeoutMs: 25000,
    maxSemanticSections: 96,
    maxSemanticText: 1500,
    verifyCanvasOverview: async () => ({ target: verifyTarget(), overview: { path, title: "Course topic" } }),
    extractCanvasHtmlText: () => ({ segments: [] }),
    discoverCanvasMaterials: discover,
    requireCanvasScanUser: async (scope) => assert.equal(userId, scope.userId),
    extractCanvasMaterials: extract ?? (async () => ({ texts: new Map(), limited: false })),
    rankCanvasMaterials: rank ?? ((_overview, candidates) => candidates),
    canvasRankingVersion: "canvas-content-1",
    chrome: { runtime },
  });
  const controller = new AbortController();
  flow.setPanel({
    path, controller, host: { remove() { removed = true; } },
    panel: { heading: { focus() {} }, render: (state, details) => renders.push({ state, details }) },
  });
  const click = () => events.get("click")({ isTrusted: true, button: 0, composedPath: () => [new TestAnchor()] });
  const toolbar = (sender) => {
    let response;
    events.get("runtime-message")({ type: "canvas-overview-toolbar" }, sender, (result) => { response = result; });
    return response;
  };
  return { ...flow, calls, renders, click, toolbar, runtime, signal: controller.signal, removed: () => removed };
}

test("the trusted extension toolbar can reopen a closed assignment panel", async () => {
  const saved = { links: [], scannedAt: 100, coverage: "complete", rankingVersion: "test-1" };
  const flow = mockCanvasResultsFlow({ verifyTarget: () => target, sendMessage: () => ({ ok: true, result: { result: saved } }) });
  const toolbar = { id: flow.runtime.id, url: flow.runtime.getURL("popup.html") };
  flow.close();
  let reopened;
  flow.mountWith((request) => {
    request.panel = { heading: { focus() {} }, render: (state, details) => flow.renders.push({ state, details }) };
    reopened = flow.run("open");
    return reopened;
  });
  assert.equal(flow.toolbar({ ...toolbar, url: target.origin }), undefined);
  assert.equal(flow.toolbar({ ...toolbar, id: "another-extension" }), undefined);
  assert.equal(flow.toolbar(toolbar), true);
  await reopened;
  assert.equal(flow.renders.at(-1).state, "empty");
  assert.equal(flow.renders.at(-1).details.scannedAt, 100);
});

test("the popup opens the assignment panel in the active tab and keeps unsupported tabs in the popup", async () => {
  const popup = readFileSync(join(__dirname, "..", "extension", "popup.js"), "utf8");
  for (const accepted of [true, false]) {
    let click;
    let closed = false;
    const button = { addEventListener(_event, handler) { click = handler; } };
    const status = { hidden: true };
    runInNewContext(popup, {
      document: { querySelector: (query) => query === ".open-materials" ? button : status },
      window: { close() { closed = true; } },
      chrome: { tabs: {
        query: async () => [{ id: 42 }],
        async sendMessage(tabId, message, options) {
          assert.equal(tabId, 42);
          assert.equal(message.type, "canvas-overview-toolbar");
          assert.equal(options.frameId, 0);
          return accepted;
        },
      } },
    });
    await click();
    assert.equal(closed, accepted);
    assert.equal(status.hidden, accepted);
  }
});

test("a content script left open during an extension reload handles a synchronous messaging error", () => {
  const flow = mockCanvasResultsFlow({
    sendClick() { throw new Error("Extension context invalidated."); },
  });
  assert.doesNotThrow(flow.click);
  assert.equal(flow.stopped(), true);
  assert.equal(flow.signal.aborted, true);
  assert.equal(flow.removed(), true);
});

test("an invalidated cache request unwinds the panel and stops further work", async () => {
  let clicks = 0;
  const flow = mockCanvasResultsFlow({
    verifyTarget: () => target,
    search: "?return_to=https%3A%2F%2Fexample.instructure.com%2Fcalendar%23view_name%3Dmonth",
    sendMessage: () => Promise.reject(new Error("Extension context invalidated.")),
    sendClick: () => { clicks += 1; },
  });
  await flow.run("open");
  flow.click();
  assert.deepEqual(flow.calls.map(({ action }) => action), ["open"]);
  assert.deepEqual(flow.renders.map(({ state }) => state), ["loading"]);
  assert.equal(flow.stopped(), true);
  assert.equal(flow.removed(), true);
  assert.equal(clicks, 0);
});

test("a detached Chrome runtime stops the panel before it can start another scan", async () => {
  const flow = mockCanvasResultsFlow({ verifyTarget: () => assert.fail("Detached context verified Canvas.") });
  delete flow.runtime.id;
  await flow.run("open");
  assert.equal(flow.stopped(), true);
  assert.equal(flow.signal.aborted, true);
  assert.equal(flow.removed(), true);
  assert.equal(flow.calls.length, 0);
  assert.equal(flow.renders.length, 0);
});

test("a malformed result cannot crash the panel or produce a bogus Canvas link", async () => {
  const saved = {
    links: [null, { type: "file", id: "bad", label: "Invalid" }, { type: "file", id: "42", label: "Course guide" }],
    scannedAt: "invalid date",
    coverage: "complete",
  };
  const flow = mockCanvasResultsFlow({ verifyTarget: () => target, sendMessage: () => ({ ok: true, result: { result: saved } }) });
  await flow.run("open");

  const rendered = flow.renders.at(-1);
  assert.deepEqual(Array.from(rendered.details.links, ({ href }) => href), [`${target.origin}/courses/21/files/42`]);
  assert.equal(rendered.details.scannedAt, undefined);
  assert.match(rendered.details.status, /could not be displayed/);
});

test("uses the verified account to reopen results and withholds them if that account changes", async () => {
  let verifiedTarget = target;
  const saved = { links: [], scannedAt: 100, coverage: "complete", rankingVersion: "test-1" };
  const flow = mockCanvasResultsFlow({
    verifyTarget: () => verifiedTarget,
    sendMessage: ({ action }) => action === "open" ? { ok: true, result: { result: saved } } : { ok: false },
  });
  await flow.run("open");
  assert.equal(flow.calls[0].target, target);
  assert.equal(flow.renders.at(-1).state, "empty");
  assert.equal(flow.renders.at(-1).details.scannedAt, saved.scannedAt);
  await flow.run("refresh");
  assert.equal(flow.renders.at(-1).details.scannedAt, saved.scannedAt);
  assert.match(flow.renders.at(-1).details.status, /previous scan/);

  verifiedTarget = { ...target, userId: "3" };
  await flow.run("refresh");
  assert.equal(flow.calls.length, 2);
  assert.equal(flow.renders.at(-1).state, "error");
  assert.match(flow.renders.at(-1).details.status, /account changed/);
  assert.equal(flow.renders.at(-1).details.scannedAt, undefined);
});

test("discovers and saves stable course links on a miss before rendering them", async () => {
  const links = [{ type: "file", id: "42", label: "Course guide", reason: "Linked in the overview" }];
  const completed = { links, scannedAt: 100, coverage: "complete", rankingVersion: "canvas-discovery-1" };
  const flow = mockCanvasResultsFlow({
    verifyTarget: () => target,
    userId: target.userId,
    discover: async () => ({ result: completed, candidates: links, incomplete: false }),
    sendMessage: ({ action, token, result }) => {
      if (action === "open") return { ok: true, result: { token: "scan-1" } };
      assert.equal(action, "commit");
      assert.equal(token, "scan-1");
      assert.equal(result.links, completed.links);
      assert.equal(result.rankingVersion, "canvas-content-1");
      return { ok: true, result };
    },
  });
  await flow.run("open");
  assert.deepEqual(flow.calls.map(({ action }) => action), ["open", "commit"]);
  const rendered = flow.renders.at(-1);
  assert.equal(rendered.state, "results");
  assert.equal(rendered.details.links[0].href, `${target.origin}/courses/21/files/42`);
  assert.equal(rendered.details.scannedAt >= completed.scannedAt, true);
});

test("a paired comparison uses the same extracted text and saves the current ranking", async () => {
  const baseline = [{ type: "file", id: "42", label: "Current lecture", reason: "Same module" }];
  const hybrid = [{ type: "file", id: "43", label: "Related lecture", reason: "Related page" }];
  const section = { page: 2, text: "Related course material" };
  const texts = new Map([[baseline[0], [section]]]);
  const flow = mockCanvasResultsFlow({
    verifyTarget: () => target,
    userId: target.userId,
    discover: async () => ({ result: { coverage: "complete" }, candidates: baseline }),
    extract: async () => ({ texts }),
    rank: (_overview, _candidates, extracted, _coverage, scores) => {
      assert.equal(extracted, texts);
      if (!scores) return baseline;
      assert.equal(scores.get(section), 0.65);
      return hybrid;
    },
    sendMessage: (message) => {
      if (message.action === "refresh") return { ok: true, result: { token: "scan-3" } };
      if (message.action === "score-semantic") {
        assert.deepEqual(Array.from(message.sections), [section.text]);
        return { ok: true, result: { scores: [0.65] } };
      }
      assert.equal(message.action, "commit");
      assert.equal(message.result.links, baseline);
      return { ok: true, result: message.result };
    },
  });
  await flow.run("compare");
  assert.deepEqual(flow.calls.map(({ action }) => action), ["refresh", "score-semantic", "commit"]);
  const { links, comparison } = flow.renders.at(-1).details;
  assert.equal(links[0].label, "Related lecture");
  assert.equal(comparison.baseline[0].label, "Current lecture");
  assert.equal(comparison.hybrid[0].label, "Related lecture");
  assert.ok(comparison.hybridMs >= comparison.baselineMs);
});

test("displays usable partial links without saving an interrupted scan", async () => {
  const links = [{ type: "page", id: "course-guide", label: "Course guide", reason: "Linked in the overview" }];
  const partial = { links, scannedAt: 100, coverage: "limited", rankingVersion: "canvas-discovery-1" };
  const flow = mockCanvasResultsFlow({
    verifyTarget: () => target,
    userId: target.userId,
    discover: async () => ({ result: partial, incomplete: true }),
    sendMessage: ({ action }) => action === "open" ? { ok: true, result: { token: "scan-1" } } : { ok: true },
  });
  await flow.run("open");
  assert.deepEqual(flow.calls.map(({ action }) => action), ["open", "release"]);
  const rendered = flow.renders.at(-1);
  assert.equal(rendered.details.links[0].href, `${target.origin}/courses/21/pages/course-guide`);
  assert.equal(rendered.details.scannedAt, undefined);
});

test("an interrupted PDF download during refresh preserves the previously ranked list", async () => {
  const previous = { links: [{ type: "file", id: "11", label: "Old ranking", reason: "PDF page 2 matches" }],
    scannedAt: 100, coverage: "complete", rankingVersion: "canvas-content-1" };
  const provisional = { links: [], scannedAt: 200, coverage: "complete", rankingVersion: "canvas-discovery-1" };
  const flow = mockCanvasResultsFlow({
    verifyTarget: () => target,
    userId: target.userId,
    discover: async () => ({ result: provisional, candidates: [], incomplete: false }),
    extract: async () => ({ texts: new Map(), limited: true, interrupted: true }),
    sendMessage: ({ action }) => action === "refresh" ? { ok: true, result: { token: "scan-2", result: previous } } : { ok: true },
  });
  await flow.run("refresh");
  assert.deepEqual(flow.calls.map(({ action }) => action), ["refresh", "release"]);
  const rendered = flow.renders.at(-1);
  assert.equal(rendered.details.links[0].label, "Old ranking");
  assert.equal(rendered.details.scannedAt, previous.scannedAt);
  assert.match(rendered.details.status, /Text extraction was interrupted/);
});
