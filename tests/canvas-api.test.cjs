const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const origin = "https://example.instructure.com";
const assignmentPath = "/courses/21/assignments/50";
const profile = { id: "9007199254740993" };
const scripts = ["canvas-routes.js", "canvas-api.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8"))
  .join("\n");

function mockCanvas(...replies) {
  const calls = [];
  const verify = runInNewContext(`${scripts}\nverifyCanvasOverview;`, {
    URL,
    fetch: async (url, options) => {
      calls.push({ url, options });
      assert.ok(replies.length, `Unexpected request to ${url}`);
      const reply = replies.shift();
      return {
        ok: true,
        url: url.href,
        status: 200,
        headers: new Headers({ "content-type": reply.mediaType ?? "application/json; charset=utf-8" }),
        text: async () => reply.body ?? JSON.stringify(reply.json),
        ...reply.response,
      };
    },
  });
  return { verify, calls };
}

test("verifies an overview and checks that the same account is still active", async () => {
  const { verify, calls } = mockCanvas(
    { body: `while(1);\n${JSON.stringify(profile)}`, mediaType: "application/json+canvas-string-ids" },
    { json: { id: 50, course_id: 21 } },
    { json: profile },
  );
  const { signal } = new AbortController();
  const { target, overview } = await verify(`${origin}${assignmentPath}/?module_item_id=12`, signal);

  assert.deepEqual({ ...target }, {
    origin, userId: profile.id, courseId: "21", targetType: "assignment", targetId: "50",
  });
  assert.equal(overview.path, assignmentPath);
  assert.deepEqual(calls.map(({ url }) => url.href), [
    `${origin}/api/v1/users/self/profile`, `${origin}/api/v1${assignmentPath}`, `${origin}/api/v1/users/self/profile`,
  ]);
  for (const { options } of calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers.Accept, "application/json+canvas-string-ids");
    assert.equal(options.signal, signal);
  }
});

test("uses one Classic Quiz target from either overview route", async () => {
  const { verify } = mockCanvas(
    { json: profile }, { json: { id: 50, quiz_id: 90 } }, { json: profile },
    { json: profile }, { json: { id: 90 } }, { json: profile },
  );
  const { target: assignment } = await verify(`${origin}${assignmentPath}`);
  const { target: quiz } = await verify(`${origin}/courses/21/quizzes/90`);

  assert.deepEqual(assignment, quiz);
  assert.equal(quiz.targetType, "quiz");
  assert.equal(quiz.targetId, "90");
});

test("withholds the verified target when the account changes during verification", async () => {
  const { verify } = mockCanvas({ json: profile }, { json: { id: 50 } }, { json: { id: 2 } });
  await assert.rejects(verify(`${origin}${assignmentPath}`), /Canvas account changed/);
});

test("rejects login redirects and HTML before requesting the overview", async () => {
  for (const reply of [
    { response: { type: "opaqueredirect", ok: false, status: 0 } },
    { mediaType: "text/html; charset=utf-8", body: "<html>Sign in</html>" },
    { response: { ok: false, status: 401 } },
    { json: { id: 9007199254740992 } },
  ]) {
    const { verify, calls } = mockCanvas(reply);
    await assert.rejects(verify(`${origin}${assignmentPath}`), /verify your Canvas session/);
    assert.equal(calls.length, 1);
  }
});

test("withholds results for a restricted or mismatched overview", async () => {
  for (const reply of [
    { response: { ok: false, status: 403 } },
    { json: { id: 50, locked_for_user: true } },
    { json: { id: 50, published: false } },
    { json: { id: 51 } },
    { json: { id: 50, course_id: 22 } },
    { mediaType: "text/plain", json: { id: 50 } },
    { json: { id: 50 }, response: { url: "https://elsewhere.instructure.com/api/v1/courses/21/assignments/50" } },
  ]) {
    const { verify } = mockCanvas({ json: profile }, reply);
    await assert.rejects(verify(`${origin}${assignmentPath}`), /verify access/);
  }
});

test("accepts a closed assignment when Canvas explicitly allows viewing the overview", async () => {
  const { verify } = mockCanvas({ json: profile }, { json: {
    id: 50, course_id: 21, published: true, locked_for_user: true,
    lock_info: { can_view: true, lock_at: "2026-11-06T04:59:59Z" }, description: "<p>Visible instructions</p>",
  } }, { json: profile });
  const { overview } = await verify(`${origin}${assignmentPath}`);
  assert.equal(overview.description, "<p>Visible instructions</p>");
});

test("starts no API requests for attempts, module wrappers, or other origins", async () => {
  const { verify, calls } = mockCanvas();
  for (const url of [
    `${origin}/courses/21/quizzes/90/take`,
    `${origin}/courses/21/quizzes/90?attempt=1`,
    `${origin}/courses/21/modules/items/17`,
    `https://example.com${assignmentPath}`,
  ]) {
    await assert.rejects(verify(url), /verify access/);
  }
  assert.equal(calls.length, 0);
});
