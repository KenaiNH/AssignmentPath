import { AnnotationMode } from "./vendor/pdfjs/pdf.min.mjs";
import { openLocalPdf } from "./local-pdf.mjs";

const params = new URLSearchParams(location.search);
const title = document.querySelector("#pdf-title");
const status = document.querySelector("#pdf-status");
const navigationForm = document.querySelector("#pdf-navigation");
const numberInput = document.querySelector("#pdf-number");
const previous = document.querySelector("#pdf-prev");
const next = document.querySelector("#pdf-next");
const scrollView = document.querySelector(".pdf-document");
const pageStack = document.querySelector("#pdf-pages");
const pageInset = Number.parseFloat(getComputedStyle(scrollView).paddingBlockStart);
const pages = [];
const renderedPages = new Set();
let pdf;
let session;
let currentPage = 0;
let nearbyPages = [];
let activeRender;
let pendingFrame = 0;
let closed = false;

const canvasFile = canvasUrl(params.get("file"));
if (canvasFile && !canvasFile.username && !canvasFile.password && !canvasFile.search && !canvasFile.hash
  && /^\/courses\/[1-9]\d*\/files\/[1-9]\d*$/.test(canvasFile.pathname)) {
  document.querySelector("#pdf-canvas").href = canvasFile.href;
  document.querySelector("#pdf-download").href = `${canvasFile.href}/download?download_frd=1`;
  document.querySelector(".pdf-fallbacks").hidden = false;
}

async function limitPdfWait(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("PDF preview timed out.")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function updatePageControls(force = false) {
  previous.disabled = currentPage <= 1;
  next.disabled = currentPage >= pdf.numPages;
  if (force || document.activeElement !== numberInput) numberInput.value = currentPage;
}

function jumpToPage(number) {
  if (!Number.isSafeInteger(number) || number < 1 || number > pages.length) return;
  const { element } = pages[number - 1];
  scrollView.scrollTop += element.getBoundingClientRect().top - scrollView.getBoundingClientRect().top - pageInset;
  currentPage = number;
  updatePageControls(true);
  scheduleVisiblePages();
}

function updateEndSpace() {
  const last = pages.at(-1)?.element;
  if (!last) return;
  // Give the last page enough space to align with the top, even in a tall window.
  const space = Math.max(0, scrollView.clientHeight - last.offsetHeight - 2 * pageInset);
  pageStack.style.paddingBlockEnd = `${space}px`;
}

function pageAt(viewportY) {
  let start = 0;
  let end = pages.length - 1;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (pages[middle].element.getBoundingClientRect().bottom <= viewportY) start = middle + 1;
    else end = middle;
  }
  return start + 1;
}

function scheduleVisiblePages() {
  if (pendingFrame || !pages.length || closed) return;
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    const { top, bottom } = scrollView.getBoundingClientRect();
    currentPage = pageAt(top + pageInset + 1);
    updatePageControls();
    const lastVisible = Math.max(currentPage, pageAt(bottom - pageInset));
    const first = Math.max(1, currentPage - 1);
    const last = Math.min(pages.length, lastVisible + 1, currentPage + 7);
    nearbyPages = Array.from({ length: last - first + 1 }, (_, index) => pages[first + index - 1]);
    nearbyPages.sort((a, b) => Math.abs(a.number - currentPage) - Math.abs(b.number - currentPage));

    if (activeRender && !nearbyPages.includes(activeRender.sheet)) {
      activeRender.canceled = true;
      activeRender.task?.cancel();
    }
    for (const sheet of renderedPages) {
      if (nearbyPages.includes(sheet)) continue;
      sheet.canvas.width = 0;
      sheet.canvas.height = 0;
      sheet.element.replaceChildren(sheet.placeholder);
      sheet.canvas = undefined;
      renderedPages.delete(sheet);
    }
    void renderNearbyPages();
  });
}

function resizeSheet(sheet, width, height) {
  const anchor = sheet.number < currentPage ? pages[currentPage - 1].element : undefined;
  const anchorTop = anchor?.getBoundingClientRect().top;
  sheet.element.style.aspectRatio = `${width} / ${height}`;
  updateEndSpace();
  if (anchor) scrollView.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
  scheduleVisiblePages();
}

async function renderNearbyPages() {
  if (activeRender || closed) return;
  const sheet = nearbyPages.find((candidate) => !candidate.canvas && !candidate.failed);
  if (!sheet) return;
  const operation = { sheet, canceled: false };
  activeRender = operation;
  let page;
  try {
    page = await limitPdfWait(pdf.getPage(sheet.number), 10000);
    if (operation.canceled || closed) return;
    const { width, height } = page.getViewport({ scale: 1 });
    if (!Number.isFinite(Math.max(width, height)) || width <= 0 || height <= 0) throw new Error("Invalid PDF page size.");
    resizeSheet(sheet, width, height);
    const displayWidth = sheet.element.clientWidth;
    const viewport = page.getViewport({ scale: Math.min(2500 / Math.max(width, height),
      displayWidth * Math.min(window.devicePixelRatio || 1, 2) / width) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `PDF page ${sheet.number}`);
    operation.task = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE });
    await limitPdfWait(operation.task.promise, 15000);
    if (operation.canceled || closed) return;
    sheet.canvas = canvas;
    sheet.element.replaceChildren(canvas);
    renderedPages.add(sheet);
  } catch {
    operation.task?.cancel();
    if (!operation.canceled && !closed) {
      sheet.failed = true;
      sheet.placeholder.textContent = `Could not display page ${sheet.number}. Open the file in Canvas or download it.`;
    }
  } finally {
    page?.cleanup();
    activeRender = undefined;
    scheduleVisiblePages();
  }
}

function buildPageStack(total) {
  const fragment = document.createDocumentFragment();
  for (let number = 1; number <= total; number += 1) {
    const element = document.createElement("div");
    element.className = "pdf-sheet";
    const placeholder = document.createElement("p");
    placeholder.className = "pdf-placeholder";
    placeholder.textContent = `Page ${number}`;
    element.append(placeholder);
    fragment.append(element);
    pages.push({ number, element, placeholder });
  }
  pageStack.append(fragment);
  updateEndSpace();
}

async function loadPdf() {
  const request = params.get("request");
  const response = request ? await limitPdfWait(chrome.runtime.sendMessage({ type: "load-canvas-pdf", request }), 35000) : null;
  if (!response?.data) {
    status.textContent = response?.oversized ? "This PDF is over the 5 MiB preview limit. Open it in Canvas or download it."
      : "Could not open the preview. Open the file in Canvas or download it. To retry the preview, open the page from AssignmentPath again.";
    return;
  }
  if (response.label) {
    title.textContent = response.label;
    document.title = `${response.label} · AssignmentPath`;
  }
  session = openLocalPdf(Uint8Array.from(atob(response.data), (character) => character.charCodeAt(0)));
  pdf = await limitPdfWait(session.task.promise, 12000);
  numberInput.max = pdf.numPages;
  document.querySelector("#pdf-total").textContent = `of ${pdf.numPages}`;
  navigationForm.hidden = false;
  const requestedPage = Number(params.get("page"));
  const validPage = Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= pdf.numPages;
  if (requestedPage > pdf.numPages) status.textContent = `Page ${requestedPage} is outside this PDF. Showing page 1.`;
  else status.hidden = true;
  buildPageStack(pdf.numPages);
  jumpToPage(validPage ? requestedPage : 1);
}

navigationForm.addEventListener("submit", (event) => {
  event.preventDefault();
  jumpToPage(numberInput.valueAsNumber);
});
previous.addEventListener("click", () => jumpToPage(currentPage - 1));
next.addEventListener("click", () => jumpToPage(currentPage + 1));
scrollView.addEventListener("scroll", scheduleVisiblePages, { passive: true });
const resizeObserver = new ResizeObserver(() => {
  updateEndSpace();
  scheduleVisiblePages();
});
resizeObserver.observe(scrollView);
window.addEventListener("pagehide", () => {
  closed = true;
  resizeObserver.disconnect();
  cancelAnimationFrame(pendingFrame);
  activeRender?.task?.cancel();
  session?.close();
}, { once: true });
loadPdf().catch(() => {
  session?.close();
  session = undefined;
  status.textContent = "Could not render this PDF. Open it in Canvas or download it.";
});
