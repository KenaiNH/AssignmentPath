import { extractLocalPdf } from "../extension/pdf-text.mjs";
import { imageOfficeFixture, testOfficeExtraction } from "./office-text.browser.mjs";

function pdfFixture(texts = ["Course introduction", "Cellular respiration and glycolysis"]) {
  const stream = (text) => {
    const content = text ? `BT /F1 12 Tf 10 50 Td (${text}) Tj ET` : "0 0 20 20 re f";
    return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${texts.map((_, index) => `${index + 4} 0 R`).join(" ")}] /Count ${texts.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...texts.map((_, index) => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] "
      + `/Resources << /Font << /F1 3 0 R >> >> /Contents ${index + texts.length + 4} 0 R >>`),
    ...texts.map(stream),
  ];
  return buildPdf(objects);
}

function buildPdf(objects) {
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

async function testLocalOcr() {
  const canvas = new OffscreenCanvas(760, 240);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  context.font = "bold 64px Arial";
  context.fillText("DATABASE JOINS", 48, 135);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const rows = [];
  const hex = Array.from({ length: 256 }, (_, number) => number.toString(16).padStart(2, "0"));
  for (let offset = 0; offset < pixels.length; offset += 4) rows.push(hex[pixels[offset]]);
  const imageHex = rows.join("") + ">";
  const draw = `q ${canvas.width} 0 0 ${canvas.height} 0 0 cm /Scan Do Q`;
  const imagePdf = buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${canvas.width} ${canvas.height}] /Resources << /XObject << /Scan 4 0 R >> >> /Contents 5 0 R >>`,
    `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${imageHex.length} >>\nstream\n${imageHex}\nendstream`,
    `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`,
  ]);
  const pdf = await extractLocalPdf(imagePdf, { pageLimit: 60, textLimit: 2000, ocr: true });
  if (pdf.coverage.noText.length || pdf.segments[0]?.page !== 1 || !pdf.segments[0].ocr
    || !/database joins/i.test(pdf.segments[0].text)) {
    throw new Error(`Image PDF OCR failed: ${JSON.stringify(pdf)}`);
  }
  const image = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  const { extractLocalOfficeDocument } = await import("../extension/office-text.mjs");
  const deck = await extractLocalOfficeDocument(await imageOfficeFixture(image), "pptx", { slideLimit: 60, textLimit: 2000, ocr: true });
  if (deck.coverage.noText.length || deck.coverage.hidden !== 1 || deck.segments[0]?.ocr
    || deck.segments[1]?.slide !== 2 || !deck.segments[1].ocr
    || !/speaker notes kept\ndatabase joins/i.test(deck.segments[1].text)) {
    throw new Error(`Embedded slide OCR failed: ${JSON.stringify(deck)}`);
  }
  const file = { type: "file", id: "2", source: "course-file", label: "Lecture.pptx", metadata: {}, reason: "Recent course file" };
  const handout = { ...file, id: "3", label: "Handout.pdf" };
  const links = rankCanvasMaterials({ title: "Database joins", description: "" }, [file, handout],
    new Map([[file, deck.segments], [handout, pdf.segments]]));
  if (!links.find(({ id }) => id === "2")?.reason.includes("Slide 2 matches “database joins” · Includes OCR text")
    || !links.find(({ id }) => id === "3")?.reason.includes("PDF page 1 matches “database joins” · Includes OCR text")) {
    throw new Error("Recognized slide and page text did not affect ranking.");
  }
}

async function testBrowserExtraction() {
  const page = extractCanvasHtmlText("<h2>Cellular respiration</h2><p>Glycolysis and ATP</p>"
    + "<script>script marker</script><style>style marker</style><p hidden>hidden marker</p>"
    + '<iframe src="/inert-test"></iframe><img src="/inert-test">');
  if (page.segments[0]?.text !== "Cellular respiration Glycolysis and ATP") throw new Error("Incorrect visible Page text.");

  const pdf = await extractLocalPdf(pdfFixture(), { pageLimit: 2, textLimit: 1000 }).catch((error) => {
    throw new Error(`Normal PDF extraction failed: ${error.message}`);
  });
  if (pdf.truncated || pdf.segments.length !== 2 || pdf.segments[1].page !== 2
    || pdf.segments[1].text !== "Cellular respiration and glycolysis") {
    throw new Error("PDF text or page attribution did not match the fixture.");
  }
  const capped = await extractLocalPdf(pdfFixture(), { pageLimit: 1, textLimit: 6 }).catch((error) => {
    throw new Error(`Capped PDF extraction failed: ${error.message}`);
  });
  if (!capped.truncated || capped.segments.length !== 1 || capped.segments[0].text !== "Course") {
    throw new Error("PDF page or text limit was not honored.");
  }
  const lecture = Array.from({ length: 40 }, (_, index) => index === 0 ? "Introduction ".repeat(180)
    : index === 1 ? "" : index === 34 ? "Database joins" : "Background");
  const longPdf = await extractLocalPdf(pdfFixture(lecture), { pageLimit: maxLectureLocations, textLimit: maxLectureLocationText });
  if (longPdf.coverage.total !== 40 || longPdf.coverage.noText.join() !== "2" || longPdf.segments.length !== 39
    || longPdf.segments.find(({ page }) => page === 35)?.text !== "Database joins") {
    throw new Error("A dense or textless PDF page blocked later exact matches.");
  }
  const sampled = await extractLocalPdf(pdfFixture(Array.from({ length: 74 }, () => "Background")),
    { pageLimit: maxLectureLocations, textLimit: maxLectureLocationText });
  if (!sampled.truncated || sampled.segments.length !== 60 || sampled.segments[0]?.page !== 1
    || sampled.segments.at(-1)?.page !== 74 || sampled.coverage.total !== 74) {
    throw new Error("Long PDF sampling failed to preserve coverage and original page numbers.");
  }
  const longDeck = await testOfficeExtraction();
  const lectureFiles = [
    { type: "file", id: "1", source: "same-module", label: "Module 3 Lecture.pdf", metadata: {}, reason: "Same module" },
    { type: "file", id: "2", source: "same-module", label: "Module 3 Lecture.pptx", metadata: {}, reason: "Same module" },
  ];
  const texts = new Map([[lectureFiles[0], longPdf.segments], [lectureFiles[1], longDeck.segments]]);
  const results = rankCanvasMaterials({ title: "Database joins", description: "" }, lectureFiles, texts);
  if (!results.find(({ id }) => id === "1")?.reason.includes("PDF page 35 matches “database joins”")
    || !results.find(({ id }) => id === "2")?.reason.includes("Slide 35 matches “database joins”")) {
    throw new Error("Ranked results did not cite location 35 from both parsed lecture files.");
  }
  await testLocalOcr();
}

const outcome = document.querySelector("#outcome");
testBrowserExtraction().then(
  () => { outcome.textContent = "PASS extraction"; },
  (error) => { outcome.textContent = `FAIL extraction ${error.message}`; },
);
