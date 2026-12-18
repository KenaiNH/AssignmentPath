import { OfficeZipLimitError, openOfficeZip } from "./office-zip.mjs";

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

async function readXml(zip, path) {
  const bytes = await zip.read(path);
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

async function readRelationships(zip, owner, kind) {
  const root = await readXml(zip, relationshipsPart(owner));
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

async function slideText(zip, slidePath) {
  const root = await readXml(zip, slidePath);
  if (!hasName(root, "presentation", "sld")) throw new Error("Invalid PowerPoint slide part.");
  if (["0", "false"].includes(root.getAttribute("show"))) return "";

  const content = elements(root, "presentation", "cSld")[0];
  const visibleText = content ? paragraphs(content, "drawing") : "";
  const notesPath = [...(await readRelationships(zip, slidePath, "notesSlide")).values()].find(Boolean);
  if (!notesPath) return visibleText;
  const notes = await readXml(zip, notesPath);
  if (!hasName(notes, "presentation", "notes")) throw new Error("Invalid PowerPoint speaker notes part.");
  const notesShapes = elements(notes, "presentation", "sp").filter((shape) =>
    elements(shape, "presentation", "ph").some((placeholder) => placeholder.getAttribute("type") === "body"));
  return [visibleText, ...notesShapes.map((shape) => paragraphs(shape, "drawing"))].filter(Boolean).join("\n");
}

async function powerPointText(zip, presentationPath, slideLimit, textLimit, signal) {
  const presentation = await readXml(zip, presentationPath);
  if (!hasName(presentation, "presentation", "presentation")) throw new Error("Invalid PowerPoint presentation part.");
  const list = elements(presentation, "presentation", "sldIdLst")[0];
  if (!list) return { segments: [], truncated: false };
  const slides = elements(list, "presentation", "sldId");
  const relationships = await readRelationships(zip, presentationPath, "slide");
  const segments = [];
  let remaining = textLimit;
  let truncated = slides.length > slideLimit;
  for (const [index, slide] of slides.slice(0, slideLimit).entries()) {
    try {
      signal.throwIfAborted();
      const id = namespaces.officeRelations.map((namespace) => slide.getAttributeNS(namespace, "id")).find(Boolean);
      const path = relationships.get(id);
      if (!path) throw new Error("PowerPoint slide has no supported relationship.");
      const text = await slideText(zip, path);
      if (text.length > remaining) truncated = true;
      if (text && remaining) segments.push({ text: text.slice(0, remaining), slide: index + 1 });
      remaining -= Math.min(remaining, text.length);
      if (!remaining) {
        truncated ||= index + 1 < slides.length;
        break;
      }
    } catch (error) {
      if (!(error instanceof OfficeZipLimitError)) throw error;
      truncated = true;
      break;
    }
  }
  return { segments, truncated };
}

export async function extractLocalOfficeDocument(bytes, format, { slideLimit, textLimit }) {
  if (!["docx", "pptx"].includes(format)) throw new Error("Unsupported Office format.");
  const signal = AbortSignal.timeout(officeParseTimeoutMs);
  const zip = openOfficeZip(bytes, signal);
  const rootRelationships = await readRelationships(zip, "", "officeDocument");
  const path = [...rootRelationships.values()].find(Boolean)
    ?? (format === "docx" ? "word/document.xml" : "ppt/presentation.xml");
  if (format === "docx") return wordText(zip, path, textLimit);
  return powerPointText(zip, path, slideLimit, textLimit, signal);
}
