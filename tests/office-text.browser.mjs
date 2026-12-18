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

export async function imageOfficeFixture(image) {
  return officeZipFixture([
    { name: "ppt/presentation.xml", content: `<p:presentation xmlns:p="${presentationNs}" xmlns:r="${relationshipBase}">`
      + '<p:sldIdLst><p:sldId r:id="first"/><p:sldId r:id="second"/><p:sldId r:id="hidden"/></p:sldIdLst></p:presentation>' },
    { name: "ppt/_rels/presentation.xml.rels", content: relationships(
      ["first", "slide", "slides/slide1.xml"], ["second", "slide", "slides/slide2.xml"], ["hidden", "slide", "slides/slide3.xml"],
    ) },
    { name: "ppt/slides/slide1.xml", content: slide("Selectable introduction") },
    { name: "ppt/slides/slide2.xml", content: `<p:sld xmlns:p="${presentationNs}" xmlns:a="${drawingNs}" xmlns:r="${relationshipBase}">`
      + '<p:cSld><p:spTree><p:pic><p:blipFill><a:blip r:embed="picture"/><a:srcRect/></p:blipFill></p:pic>'
      + '<p:pic><p:blipFill><a:blip r:embed="external"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>' },
    { name: "ppt/slides/_rels/slide2.xml.rels", content: relationships(
      ["picture", "image", "../media/demo.png"], ["external", "image", "https://office-package.invalid/inert-test.png", "External"],
      ["notes", "notesSlide", "../notesSlides/notesSlide2.xml"],
    ) },
    { name: "ppt/notesSlides/notesSlide2.xml", content: `<p:notes xmlns:p="${presentationNs}" xmlns:a="${drawingNs}"><p:cSld>`
      + '<p:sp><p:ph type="body"/><a:p><a:r><a:t>Speaker notes kept</a:t></a:r></a:p></p:sp></p:cSld></p:notes>' },
    { name: "ppt/slides/slide3.xml", content: slide("Hidden slide").replace("<p:sld ", '<p:sld show="0" ') },
    { name: "ppt/media/demo.png", content: image },
  ]);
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

  const longDeck = await officeZipFixture([
    { name: "ppt/presentation.xml", content: `<p:presentation xmlns:p="${presentationNs}" xmlns:r="${relationshipBase}">`
      + `<p:sldIdLst>${Array.from({ length: 40 }, (_, index) => `<p:sldId r:id="s${index + 1}"/>`).join("")}`
      + "</p:sldIdLst></p:presentation>" },
    { name: "ppt/_rels/presentation.xml.rels", content: relationships(
      ...Array.from({ length: 40 }, (_, index) => [`s${index + 1}`, "slide", `slides/slide${index + 1}.xml`]),
    ) },
    ...Array.from({ length: 40 }, (_, index) => ({
      name: `ppt/slides/slide${index + 1}.xml`,
      content: index === 0 ? slide("A long introduction ".repeat(150)) : index === 1 ? slide("")
        : index === 2 ? slide("Hidden content").replace("<p:sld ", '<p:sld show="0" ')
          : slide(index === 34 ? "Database joins" : "Background"),
    })),
  ]);
  const long = await extractLocalOfficeDocument(longDeck, "pptx", { slideLimit: 60, textLimit: 2000 });
  if (long.coverage.total !== 40 || long.coverage.noText.join() !== "2" || long.coverage.hidden !== 1
    || long.segments.length !== 38 || long.segments[0]?.text.length > 2000
    || long.segments.find(({ slide }) => slide === 35)?.text !== "Database joins") {
    throw new Error("PowerPoint extraction did not preserve late slide matches and coverage.");
  }
  const unsafe = await officeZipFixture([{ name: "word/document.xml", content: '<!DOCTYPE doc SYSTEM "/inert-test"><doc/>' }]);
  try {
    await extractLocalOfficeDocument(unsafe, "docx", settings);
    throw new Error("Expected the document type to be rejected.");
  } catch (error) {
    if (!error.message.includes("cannot contain a document type")) throw error;
  }
  return long;
}
