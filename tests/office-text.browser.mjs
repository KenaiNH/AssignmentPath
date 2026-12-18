import { extractLocalOfficeDocument } from "../extension/office-text.mjs";
import { officeZipFixture } from "./office-fixtures.mjs";

const relationshipBase = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const presentationNs = "http://schemas.openxmlformats.org/presentationml/2006/main";
const drawingNs = "http://schemas.openxmlformats.org/drawingml/2006/main";
const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function relationships(...items) {
  return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target, mode]) =>
    `<Relationship Id="${id}" Type="${relationshipBase}/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ""}/>`).join("")}</Relationships>`;
}

function slide(text) {
  return `<p:sld xmlns:p="${presentationNs}" xmlns:a="${drawingNs}"><p:cSld><p:spTree><p:sp><p:txBody>`
    + `<a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
}

export async function testOfficeExtraction() {
  const settings = { slideLimit: 24, textLimit: 1000 };
  const word = await officeZipFixture([
    { name: "_rels/.rels", content: relationships(["rId1", "officeDocument", "content/guide.xml"]) },
    { name: "content/guide.xml", compressed: true, content: `<doc:document xmlns:doc="${wordNs}"><doc:body>`
      + '<doc:p><doc:r><doc:t>Cellular respir</doc:t></doc:r><doc:r><doc:t>ation &amp; ATP</doc:t></doc:r></doc:p>'
      + '<doc:tbl><doc:tr><doc:tc><doc:p><doc:r><doc:t>Glycolysis</doc:t></doc:r></doc:p></doc:tc></doc:tr></doc:tbl>'
      + '</doc:body></doc:document>' },
  ]);
  const document = await extractLocalOfficeDocument(word, "docx", settings);
  if (document.truncated || document.segments[0]?.text !== "Cellular respiration & ATP\nGlycolysis") {
    throw new Error("Word extraction did not preserve runs and paragraph boundaries.");
  }

  const deck = await officeZipFixture([
    { name: "ppt/presentation.xml", content: `<p:presentation xmlns:p="${presentationNs}" xmlns:r="${relationshipBase}">`
      + '<p:sldIdLst><p:sldId r:id="first"/><p:sldId r:id="second"/></p:sldIdLst></p:presentation>' },
    { name: "ppt/_rels/presentation.xml.rels", content: relationships(
      ["first", "slide", "slides/slide9.xml"], ["second", "slide", "slides/slide2.xml"],
      ["external", "slide", "https://office-package.invalid/inert-test", "External"],
    ) },
    { name: "ppt/slides/slide2.xml", content: slide("Second slide") },
    { name: "ppt/slides/slide9.xml", compressed: true, content: slide("First slide") },
    { name: "ppt/slides/_rels/slide9.xml.rels", content: relationships(["notes", "notesSlide", "../notesSlides/notesSlide7.xml"]) },
    { name: "ppt/notesSlides/notesSlide7.xml", content: `<p:notes xmlns:p="${presentationNs}" xmlns:a="${drawingNs}"><p:cSld>`
      + '<p:sp><p:ph type="sldNum"/><a:p><a:r><a:t>Page number placeholder</a:t></a:r></a:p></p:sp>'
      + '<p:sp><p:ph type="body"/><a:p><a:r><a:t>Glycolysis speaker notes</a:t></a:r></a:p></p:sp></p:cSld></p:notes>' },
  ]);
  const presentation = await extractLocalOfficeDocument(deck, "pptx", settings);
  const expected = [{ slide: 1, text: "First slide\nGlycolysis speaker notes" }, { slide: 2, text: "Second slide" }];
  if (presentation.truncated || presentation.segments.length !== 2 || expected.some((part, index) =>
    part.text !== presentation.segments[index].text || part.slide !== presentation.segments[index].slide)) {
    throw new Error("PowerPoint extraction lost the presentation order or speaker notes.");
  }
  const capped = await extractLocalOfficeDocument(deck, "pptx", { slideLimit: 1, textLimit: 5 });
  if (!capped.truncated || capped.segments[0].text !== "First") throw new Error("Office slide or text cap was exceeded.");

  const unsafe = await officeZipFixture([{ name: "word/document.xml", content: '<!DOCTYPE doc SYSTEM "/inert-test"><doc/>' }]);
  try {
    await extractLocalOfficeDocument(unsafe, "docx", settings);
    throw new Error("Expected the document type to be rejected.");
  } catch (error) {
    if (!error.message.includes("cannot contain a document type")) throw error;
  }
}
