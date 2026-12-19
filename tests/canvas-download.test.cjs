const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const shared = ["canvas-routes.js", "material-limits.js", "material-download.js"]
  .map((file) => readFileSync(join(__dirname, "..", "extension", file), "utf8"))
  .join("\n");
const parser = readFileSync(join(__dirname, "..", "extension", "document-parser.js"), "utf8");
const origin = "https://example.instructure.com";
const cdn = "https://inst-fs-iad-prod.inscloudgate.net";
const delivery = "https://cdn.inst-fs-iad-prod.inscloudgate.net/office/lecture.pptx?token=delivery";
const file = "/files/12345678-aaaa-bbbb-cccc-123456789abc/lecture.pptx?token=fixture";

test("accepts signed Canvas CDN links from secure Canvas origins", () => {
  const validate = runInNewContext(`${shared}\ncanvasHostedFileUrl;`, { URL });
  assert.equal(validate(origin, cdn + file)?.href, cdn + file);
  assert.equal(validate("https://other.instructure.com", cdn + file)?.href, cdn + file);
  for (const url of [
    "http://inst-fs-iad-prod.inscloudgate.net" + file, "https://other.inscloudgate.net" + file,
    cdn + file + "&token=other", cdn + file.replace("token=fixture", "next=https://outside.test"),
    cdn + "/arbitrary?token=fixture", cdn + file + "#preview",
  ]) assert.equal(validate(origin, url), null);
  for (const source of [undefined, "http://example.instructure.com", "https://example.instructure.com.invalid",
    "https://user@example.instructure.com", origin + "/courses/1", "https://outside.test"]) {
    assert.equal(validate(source, cdn + file), null);
  }
});

function mockOfficeDownload(location, byteLength = 4) {
  const data = new Uint8Array(byteLength);
  data.set([0x50, 0x4b, 0x03, 0x04]);
  const requests = [];
  const initiator = "chrome-extension://example";
  let onHeadersReceived;
  const parse = runInNewContext(`${shared}\n${parser}
    parseCanvasDocument = async (format, input) => ({ format, input });
    parseHostedCanvasDocument;`, {
    URL, AbortSignal, btoa, setTimeout, clearTimeout,
    chrome: {
      runtime: { getURL: () => initiator + "/" },
      webRequest: { onHeadersReceived: { addListener(listener, filter) {
        assert.deepEqual(Array.from(filter.urls), [cdn + "/files/*"]);
        onHeadersReceived = listener;
      } } },
    },
    async fetch(endpoint, options) {
      requests.push(endpoint.href);
      assert.equal(options.credentials, "omit");
      assert.equal(options.referrerPolicy, "no-referrer");
      if (endpoint.href === cdn + file) {
        assert.equal(options.redirect, "manual");
        const redirect = { url: endpoint.href, statusCode: 302,
          responseHeaders: [{ name: "Location", value: location }] };
        onHeadersReceived({ ...redirect, initiator: "https://outside.test",
          responseHeaders: [{ name: "Location", value: delivery }] });
        onHeadersReceived({ ...redirect, initiator });
        return { type: "opaqueredirect" };
      }
      assert.equal(endpoint.href, delivery);
      assert.equal(options.redirect, "error");
      return { url: endpoint.href, status: 200, ok: true, redirected: false,
        headers: new Headers({ "content-type": "application/octet-stream" }), body: new Blob([data]).stream() };
    },
  });
  return { parse, requests, data };
}

test("Canvas delivery accepts a PowerPoint over five MiB without cookies or referrers", async () => {
  const { parse, requests, data } = mockOfficeDownload(delivery, 6 * 1024 * 1024);
  assert.deepEqual({ ...await parse(origin, "pptx", "https://outside.test" + file) }, {});
  assert.deepEqual(requests, []);
  const { extracted } = await parse(origin, "pptx", cdn + file);
  assert.deepEqual(requests, [cdn + file, delivery]);
  assert.equal(extracted?.format, "pptx");
  assert.equal(Buffer.from(extracted.input, "base64").compare(Buffer.from(data)), 0);
});

test("Canvas delivery still enforces the PowerPoint stream limit", async () => {
  const { parse, requests } = mockOfficeDownload(delivery, 10 * 1024 * 1024 + 1);
  assert.deepEqual({ ...await parse(origin, "pptx", cdn + file) }, { oversized: true });
  assert.deepEqual(requests, [cdn + file, delivery]);
});

test("an unexpected Canvas delivery redirect is never fetched", async () => {
  const { parse, requests } = mockOfficeDownload("https://outside.test/lecture.pptx");
  assert.deepEqual({ ...await parse(origin, "pptx", cdn + file) }, {});
  assert.deepEqual(requests, [cdn + file]);
});
