import { extractLocalPdf } from "../extension/pdf-text.mjs";
import { testOfficeExtraction } from "./office-text.browser.mjs";

function pdfFixture() {
  const stream = (text) => {
    const content = `BT /F1 12 Tf 10 50 Td (${text}) Tj ET`;
    return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("Course introduction"),
    stream("Cellular respiration and glycolysis"),
  ];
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
  await testOfficeExtraction();
}

const outcome = document.querySelector("#outcome");
testBrowserExtraction().then(
  () => { outcome.textContent = "PASS extraction"; },
  (error) => { outcome.textContent = `FAIL extraction ${error.message}`; },
);
