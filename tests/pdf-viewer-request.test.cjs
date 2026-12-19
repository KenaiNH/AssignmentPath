const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const scripts = ["canvas-routes.js", "material-links.js", "pdf-viewer-request.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8")).join("\n");
const target = { origin: "https://example.instructure.com", courseId: "21", userId: "1", targetType: "assignment", targetId: "50" };
const source = { tab: { id: 4, windowId: 3 }, documentId: "source-document" };

function simulateViewer(options = {}) {
  const tabs = [];
  let expire;
  const viewer = runInNewContext(`${scripts}\n({ openPdfViewer, takePdfViewerRequest });`, {
    URL,
    crypto,
    setTimeout: (callback) => { expire = callback; return 1; },
    clearTimeout() {},
    chrome: {
      runtime: { getURL: (file) => `chrome-extension://extension/${file}` },
      tabs: {
        create: async (tab) => { tabs.push(tab); return { id: 12 }; },
        sendMessage: async (id, message, destination) => {
          assert.equal(id, source.tab.id);
          assert.equal(destination.documentId, source.documentId);
          assert.equal(message.target, target);
          assert.equal(message.fileId, "55");
          return options.sendMessage?.(message) ?? { data: "pdf-data", label: "Lecture.pdf" };
        },
      },
    },
    readHostedCanvasDocument: options.readHostedCanvasDocument,
  });
  return { ...viewer, tabs, expire: () => expire() };
}

test("opens the requested PDF page and authorizes the preview only in its new tab", async () => {
  const viewer = simulateViewer();
  assert.equal(await viewer.openPdfViewer(target, "55", 35, source), true);
  assert.equal(viewer.tabs[0].windowId, 3);
  const url = new URL(viewer.tabs[0].url);
  const key = url.searchParams.get("request");
  assert.equal(url.pathname, "/pdf-viewer.html");
  assert.equal(url.searchParams.get("page"), "35");
  assert.equal(url.searchParams.get("file"), `${target.origin}/courses/21/files/55`);
  assert.deepEqual({ ...await viewer.takePdfViewerRequest(key, { url: url.href, tab: { id: 99 } }) }, {});
  const sender = { url: url.href, tab: { id: 12 } };
  assert.deepEqual({ ...await viewer.takePdfViewerRequest(key, sender) }, { data: "pdf-data", label: "Lecture.pdf" });
  assert.deepEqual({ ...await viewer.takePdfViewerRequest(key, sender) }, {});
});

test("rejects invalid page links and expires unopened PDF requests", async () => {
  const viewer = simulateViewer();
  assert.equal(await viewer.openPdfViewer(target, "https://other.example/file", 35, source), false);
  assert.equal(await viewer.openPdfViewer(target, "55", 0, source), false);
  assert.equal(viewer.tabs.length, 0);
  await viewer.openPdfViewer(target, "55", 35, source);
  const url = new URL(viewer.tabs[0].url);
  viewer.expire();
  assert.deepEqual({ ...await viewer.takePdfViewerRequest(url.searchParams.get("request"), { url: url.href, tab: { id: 12 } }) }, {});
});

test("uses the Canvas file service and rechecks access before sending hosted PDF bytes", async () => {
  const hostedUrl = "https://storage.example/signed-fixture";
  for (const verified of [true, false]) {
    const actions = [];
    const viewer = simulateViewer({
      sendMessage({ type }) {
        actions.push(type);
        return type === "canvas-pdf-bytes" ? { hostedUrl, label: "Lecture.pdf" } : { verified };
      },
      async readHostedCanvasDocument(origin, format, url) {
        assert.equal(origin, target.origin);
        assert.equal(format, "pdf");
        assert.equal(url, hostedUrl);
        return { data: "hosted-pdf-data" };
      },
    });
    await viewer.openPdfViewer(target, "55", 35, source);
    const url = new URL(viewer.tabs[0].url);
    const result = await viewer.takePdfViewerRequest(url.searchParams.get("request"), { url: url.href, tab: { id: 12 } });
    assert.equal(result.data, verified ? "hosted-pdf-data" : undefined);
    assert.equal(result.hostedUrl, undefined);
    assert.deepEqual(actions, ["canvas-pdf-bytes", "canvas-pdf-session"]);
  }
});
