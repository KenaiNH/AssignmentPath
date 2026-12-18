import { OfficeZipLimitError, openOfficeZip } from "./office-zip.mjs";
import { lectureLocations } from "./lecture-locations.mjs";
import { recoverLectureOcr } from "./local-ocr.mjs";
import { renderOfficeOcrImage } from "./office-ocr-images.mjs";

const namespaces = {
  word: ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"],
  presentation: ["http://schemas.openxmlformats.org/presentationml/2006/main", "http://purl.oclc.org/ooxml/presentationml/main"],
  drawing: ["http://schemas.openxmlformats.org/drawingml/2006/main", "http://purl.oclc.org/ooxml/drawingml/main"],
  officeRelations: ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"],
  packageRelations: ["http://schemas.openxmlformats.org/package/2006/relationships"],
};
const archiveOrigin = "https://office-package.invalid";
const officeParseTimeoutMs = 4500;

function hasName(element, namespace, name) {
  return element?.localName === name && namespaces[namespace].includes(element.namespaceURI);
}

function elements(root, namespace, name) {
  return Array.from(root.getElementsByTagNameNS("*", name)).filter((element) => hasName(element, namespace, name));
}

async function readXml(zip, path, signal) {
  const bytes = await zip.read(path, signal);
  if (!bytes) return null;
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const xml = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (/<!DOCTYPE/i.test(xml)) throw new Error("Office XML declarations cannot contain a document type.");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.getElementsByTagName("parsererror").length) throw new Error("The Office archive contains invalid XML.");
  return document.documentElement;
}

function relationshipsPart(owner) {
  const directoryEnd = owner.lastIndexOf("/") + 1;
  return `${owner.slice(0, directoryEnd)}_rels/${owner.slice(directoryEnd)}.rels`;
}

function internalPart(owner, relationship) {
  if (relationship.getAttribute("TargetMode")?.toLowerCase() === "external") return null;
  const target = relationship.getAttribute("Target");
  if (!target || target.includes("\\")) return null;
  const url = new URL(target, `${archiveOrigin}/${owner}`);
  if (url.origin !== archiveOrigin || url.search || url.hash || url.username || url.password) return null;
  const path = decodeURIComponent(url.pathname.slice(1));
  return path.split("/").every((part) => part && part !== "." && part !== ".." && !/[\\\0]/.test(part)) ? path : null;
}

async function readRelationships(zip, owner, kind, signal) {
  const root = await readXml(zip, relationshipsPart(owner), signal);
  if (!root) return new Map();
  if (!hasName(root, "packageRelations", "Relationships")) throw new Error("Invalid Office relationships part.");
  const acceptedTypes = namespaces.officeRelations.map((namespace) => `${namespace}/${kind}`);
  const matches = elements(root, "packageRelations", "Relationship").filter((element) => acceptedTypes.includes(element.getAttribute("Type")));
  return new Map(matches.map((element) => [element.getAttribute("Id"), internalPart(owner, element)]));
}

function paragraphs(root, namespace) {
  return elements(root, namespace, "p").map((paragraph) => {
    const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT, (node) => {
      if (hasName(node, namespace, "p")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    });
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (hasName(node, namespace, "t")) text += node.textContent;
      else if (hasName(node, namespace, "tab") || hasName(node, namespace, "br")) text += " ";
    }
    return text.trim();
  }).filter(Boolean).join("\n");
}

async function wordText(zip, documentPath, textLimit) {
  const document = await readXml(zip, documentPath);
  const body = hasName(document, "word", "document") && elements(document, "word", "body")[0];
  if (!body) throw new Error("Invalid Word document part.");
  const text = paragraphs(body, "word");
  return { segments: text ? [{ text: text.slice(0, textLimit) }] : [], truncated: text.length > textLimit };
}

function slidePictures(content) {
  if (!content) return [];
  return elements(content, "drawing", "blip").map((blip) => {
    const id = namespaces.officeRelations.map((namespace) => blip.getAttributeNS(namespace, "embed")).find(Boolean);
    const fill = blip.parentElement;
    const picture = fill.parentElement;
    if (hasName(picture, "presentation", "pic")) {
      const properties = elements(picture, "presentation", "cNvPr")[0];
      if (["1", "true"].includes(properties?.getAttribute("hidden"))) return null;
    }
    if (!id) return null;
    const extent = elements(picture, "drawing", "xfrm").flatMap((node) => elements(node, "drawing", "ext"))[0];
    const area = Number(extent?.getAttribute("cx")) * Number(extent?.getAttribute("cy")) || 0;
    const crop = elements(fill, "drawing", "srcRect")[0];
    const ratio = (attribute) => Math.max(0, Math.min(1, Number(crop?.getAttribute(attribute)) / 100000 || 0));
    return { id, area, crop: { left: ratio("l"), right: ratio("r"), top: ratio("t"), bottom: ratio("b") } };
  }).filter(Boolean).sort((first, second) => second.area - first.area).slice(0, 6);
}

async function renderSlidePictures(zip, slidePath, pictures, signal) {
  const relationships = await readRelationships(zip, slidePath, "image", signal);
  const images = [];
  const checked = new Set();
  for (const { id, crop } of pictures) {
    signal.throwIfAborted();
    const path = relationships.get(id);
    if (!path || checked.has(path) || !/\.(?:png|jpe?g)$/i.test(path)) continue;
    checked.add(path);
    try {
      const bytes = await zip.read(path, signal);
      const image = bytes && await renderOfficeOcrImage(bytes, crop, signal);
      if (image) images.push(image);
    } catch (error) {
      if (!(error instanceof OfficeZipLimitError) && error?.name !== "InvalidStateError") throw error;
    }
    if (images.length === 2) break;
  }
  return images;
}

async function slideText(zip, slidePath, ocr) {
  const root = await readXml(zip, slidePath);
  if (!hasName(root, "presentation", "sld")) throw new Error("Invalid PowerPoint slide part.");
  if (["0", "false"].includes(root.getAttribute("show"))) return null;

  const content = elements(root, "presentation", "cSld")[0];
  const visibleText = content ? paragraphs(content, "drawing") : "";
  const pictures = ocr && !/\p{L}/u.test(visibleText) ? slidePictures(content) : [];
  const notesPath = [...(await readRelationships(zip, slidePath, "notesSlide")).values()].find(Boolean);
  if (!notesPath) return { text: visibleText, pictures };
  const notes = await readXml(zip, notesPath);
  if (!hasName(notes, "presentation", "notes")) throw new Error("Invalid PowerPoint speaker notes part.");
  const notesShapes = elements(notes, "presentation", "sp").filter((shape) =>
    elements(shape, "presentation", "ph").some((placeholder) => placeholder.getAttribute("type") === "body"));
  const text = [visibleText, ...notesShapes.map((shape) => paragraphs(shape, "drawing"))].filter(Boolean).join("\n");
  return { text, pictures };
}

async function powerPointText(zip, presentationPath, { slideLimit, textLimit, ocr }, signal, deadline) {
  const presentation = await readXml(zip, presentationPath);
  if (!hasName(presentation, "presentation", "presentation")) throw new Error("Invalid PowerPoint presentation part.");
  const list = elements(presentation, "presentation", "sldIdLst")[0];
  const slides = list ? elements(list, "presentation", "sldId") : [];
  const segments = [];
  const picturesBySlide = new Map();
  const coverage = { total: slides.length, noText: [], hidden: 0, timedOut: false };
  let cappedText = false;
  try {
    const relationships = slides.length ? await readRelationships(zip, presentationPath, "slide") : new Map();
    for (const number of lectureLocations(slides.length, slideLimit)) {
      if (signal.aborted || performance.now() >= deadline) {
        coverage.timedOut = true;
        break;
      }
      const slide = slides[number - 1];
      const id = namespaces.officeRelations.map((namespace) => slide.getAttributeNS(namespace, "id")).find(Boolean);
      const path = relationships.get(id);
      if (!path) throw new Error("PowerPoint slide has no supported relationship.");
      const content = await slideText(zip, path, ocr);
      if (signal.aborted || performance.now() >= deadline) {
        coverage.timedOut = true;
        break;
      }
      if (!content) {
        coverage.hidden += 1;
        continue;
      }
      if (content.pictures.length && content.text.length + 1 < textLimit) {
        picturesBySlide.set(number, { path, pictures: content.pictures });
      }
      if (!content.text) coverage.noText.push(number);
      else {
        cappedText ||= content.text.length > textLimit;
        segments.push({ slide: number, text: content.text.slice(0, textLimit).trimEnd() });
      }
    }
  } catch (error) {
    if (signal.aborted) coverage.timedOut = true;
    else if (!(error instanceof OfficeZipLimitError)) throw error;
  }
  const truncated = cappedText || coverage.timedOut || segments.length + coverage.noText.length + coverage.hidden < coverage.total;
  const extraction = { segments, truncated, coverage };
  if (coverage.timedOut || !picturesBySlide.size) return extraction;
  return recoverLectureOcr(extraction, {
    locator: "slide", locations: [...picturesBySlide.keys()], textLimit,
    render(number, ocrSignal) {
      const { path, pictures } = picturesBySlide.get(number);
      return renderSlidePictures(zip, path, pictures, ocrSignal);
    },
  });
}

export async function extractLocalOfficeDocument(bytes, format, options) {
  if (!["docx", "pptx"].includes(format)) throw new Error("Unsupported Office format.");
  const deadline = performance.now() + officeParseTimeoutMs;
  const signal = AbortSignal.timeout(officeParseTimeoutMs);
  const zip = openOfficeZip(bytes, signal);
  const rootRelationships = await readRelationships(zip, "", "officeDocument");
  const path = [...rootRelationships.values()].find(Boolean)
    ?? (format === "docx" ? "word/document.xml" : "ppt/presentation.xml");
  if (format === "docx") return wordText(zip, path, options.textLimit);
  return powerPointText(zip, path, options, signal, deadline);
}
