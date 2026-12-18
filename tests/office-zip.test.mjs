import assert from "node:assert/strict";
import { test } from "node:test";
import { OfficeZipLimitError, openOfficeZip } from "../extension/office-zip.mjs";
import { officeZipFixture } from "./office-fixtures.mjs";

test("Office ZIP validates selected compressed and stored entries", async () => {
  const zip = openOfficeZip(await officeZipFixture([
    { name: "word/document.xml", content: "Word text", compressed: true },
    { name: "ignored/assets.bin", content: "Other data", checksum: 0 },
    { name: "_rels/.rels", content: "Relations" },
  ]), new AbortController().signal);
  const decoder = new TextDecoder();
  assert.equal(decoder.decode(await zip.read("word/document.xml")), "Word text");
  assert.equal(decoder.decode(await zip.read("_rels/.rels")), "Relations");
  assert.equal(await zip.read("word/missing.xml"), null);
  await assert.rejects(zip.read("ignored/assets.bin"), /checksum/);
});

test("Office ZIP enforces declared limits and caps actual deflate output", async () => {
  const zip = openOfficeZip(await officeZipFixture([
    { name: "oversized.xml", content: "tiny", declaredSize: 1024 * 1024 + 1 },
    { name: "understated.xml", content: "a".repeat(65536), compressed: true, declaredSize: 1 },
  ]), new AbortController().signal);
  await assert.rejects(zip.read("oversized.xml"), OfficeZipLimitError);
  await assert.rejects(zip.read("understated.xml"), /beyond its declared entry size/);
});

test("Office ZIP rejects duplicate entries and excessive archive entry counts", async () => {
  const entries = [{ name: "word/document.xml", content: "One" }, { name: "word/document.xml", content: "Two" }];
  const signal = new AbortController().signal;
  const duplicate = await officeZipFixture(entries);
  assert.throws(() => openOfficeZip(duplicate, signal), /Duplicate/);
  const oversized = await officeZipFixture(Array.from({ length: 1025 }, (_, index) => ({ name: String(index), content: "" })));
  assert.throws(() => openOfficeZip(oversized, signal), OfficeZipLimitError);
});
