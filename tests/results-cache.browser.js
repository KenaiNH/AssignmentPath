const testAssignment = {
  origin: "https://example.instructure.com",
  userId: "1",
  courseId: "21",
  targetType: "assignment",
  targetId: "50",
};
const testQuiz = { ...testAssignment, targetType: "quiz" };
const otherAccount = { ...testAssignment, userId: "2" };
const otherCourse = { ...testAssignment, courseId: "22" };
const otherOrigin = { ...testAssignment, origin: "https://other.instructure.com" };
const legacyTarget = { ...testAssignment, targetId: "51" };
const secondAssignment = { ...testAssignment, targetId: "52" };
const original = {
  links: [
    { type: "file", id: "84", label: "Lecture slides", reason: "Same module" },
    { type: "page", id: "course-guide", label: "Course guide", reason: "Linked in overview" },
  ],
  scannedAt: 100,
  coverage: "complete",
  rankingVersion: "test-1",
};
const empty = { ...original, links: [] };
const source = { type: "file", id: "84", format: "pdf", version: "file-1" };
const indexedPdf = { segments: [{ page: 35, text: "Photosynthesis" }, { page: 58, text: "Database joins" }], truncated: true,
  coverage: { total: 70, noText: [3], hidden: 0, timedOut: false } };
const officeSource = { type: "file", id: "85", format: "pptx", version: "file-1",
  link: { type: "file", id: "85", label: "Notes deck" } };
const indexedSlides = { segments: [{ slide: 35, text: "Speaker notes", ocr: true }], truncated: true,
  coverage: { total: 40, noText: [], hidden: 0, timedOut: false, ocrLimited: true } };

function assertResults(condition, message) {
  if (!condition) throw new Error(message);
}

async function completeScan(target, result) {
  const { token } = await beginCanvasResults(target, true);
  assertResults(token, "Expected a scan claim.");
  return commitCanvasResults(target, token, result);
}

async function testResultsCache(phase) {
  if (phase === "seed") {
    const references = canvasOverviewLinks(testAssignment, {
      path: "/courses/21/assignments/50",
      description: '<a href="../pages/caf%C3%A9-guide">Guide</a><a href="/files/84/download?wrap=1&amp;verifier=secret">Slides</a>'
        + '<a href="https://elsewhere.instructure.com/files/9">Other host</a>'
        + '<a href="/courses/22/pages/guide">Other course</a><img src="/inert-test">',
    });
    assertResults(references.map(({ id }) => id).join() === "café-guide,84", "The inert parser must resolve only allowed material references.");
    await clearCourseResults(testAssignment);
    for (const scope of [otherAccount, otherCourse, otherOrigin]) await clearCourseResults(scope);
    const claims = await Promise.all([beginCanvasResults(testAssignment, false), beginCanvasResults(testAssignment, false)]);
    assertResults(claims.filter(({ token }) => token).length === 1, "Concurrent opens must share one claim.");
    assertResults(claims.filter(({ busy }) => busy).length === 1, "A concurrent open must see the active claim.");
    await commitCanvasResults(testAssignment, claims.find(({ token }) => token).token, original);
    for (const target of [testQuiz, otherAccount, otherCourse, otherOrigin]) {
      await completeScan(target, empty);
    }
    await updateResultsStore((store) => store.put({
      ...legacyTarget,
      schemaVersion: resultsSchemaVersion,
      rankingVersion: "sample-1",
      coverage: "complete",
      links: [{ type: "sample", id: "1", label: "Bundled sample", reason: "Sample" }],
      scannedAt: 100,
    }));
    const scan = await beginCanvasResults(testAssignment, true);
    const overlapping = await beginCanvasResults(testQuiz, true);
    const material = await beginMaterialExtraction(testAssignment, scan.token, source);
    const otherMaterial = await beginMaterialExtraction(testQuiz, overlapping.token, source);
    assertResults(material.token && otherMaterial.busy, "Overlapping targets must share one material extraction.");
    await commitMaterialExtraction(testAssignment, scan.token, source, material.token, indexedPdf);
    const secondScan = await beginCanvasResults(secondAssignment, false);
    const sharedLecture = await beginMaterialExtraction(secondAssignment, secondScan.token, source);
    assertResults(!sharedLecture.token && sharedLecture.extracted?.coverage.total === 70,
      "An unchanged lecture must reuse the index across assignments.");
    const files = [{ type: "file", id: source.id, label: "Module 3 Lecture.pdf", source: "same-module",
      reason: "Same module", metadata: {} }];
    const firstLinks = rankCanvasMaterials({ title: "Photosynthesis" }, files, new Map([[files[0], indexedPdf.segments]]));
    const secondLinks = rankCanvasMaterials({ title: "Database joins" }, files, new Map([[files[0], sharedLecture.extracted.segments]]));
    assertResults(firstLinks[0].reason.includes("PDF page 35") && secondLinks[0].reason.includes("PDF page 58"),
      "Assignments sharing a lecture must show their own ranked sections.");
    await commitCanvasResults(secondAssignment, secondScan.token, { ...original, links: secondLinks });
    const slideClaim = await beginMaterialExtraction(testAssignment, scan.token, officeSource);
    await commitMaterialExtraction(testAssignment, scan.token, officeSource, slideClaim.token, indexedSlides);
    await releaseCanvasResults(testAssignment, scan.token);
    await releaseCanvasResults(testQuiz, overlapping.token);
    return;
  }
  if (phase !== "check") throw new Error("Use ?phase=seed, then reopen with ?phase=check.");

  const { result: hit, token: hitToken } = await beginCanvasResults(testAssignment, false);
  assertResults(!hitToken, "Completed results must not claim another scan.");
  assertResults(hit.links.map(({ id }) => id).join() === "84,course-guide", "The saved link order must survive reopening.");
  assertResults(hit.scannedAt === original.scannedAt, "Reopening must retain the original scan date.");
  const { materials } = await readCourseMaterialIndex(testAssignment);
  assertResults(materials.some(({ link, extraction }) => link.id === "84" && extraction.segments[0].page === 35),
    "Older file entries must be searchable when the saved result supplies their label.");
  assertResults(materials.some(({ link }) => link.id === "85" && link.label === "Notes deck"),
    "Course search must include indexed files that were absent from the saved results.");
  const { result: otherResults } = await beginCanvasResults(secondAssignment, false);
  assertResults(otherResults.links[0].pdfPages.join() === "58", "PDF jump pages must survive cache reopening.");
  for (const target of [testQuiz, otherAccount, otherCourse, otherOrigin]) {
    const { result, token } = await beginCanvasResults(target, false);
    assertResults(!token && result.links.length === 0, "A completed empty result must be a scoped cache hit.");
  }
  for (const target of [otherAccount, otherCourse, otherOrigin]) {
    const { materials: isolatedMaterials } = await readCourseMaterialIndex(target);
    assertResults(!isolatedMaterials.length, "Course search must keep accounts, sites, and courses isolated.");
  }
  const legacy = await beginCanvasResults(legacyTarget, false);
  assertResults(!legacy.result && legacy.token, "Bundled sample rows must be superseded by real discovery.");
  await commitCanvasResults(legacyTarget, legacy.token, original);
  const { result: migrated } = await beginCanvasResults(legacyTarget, false);
  assertResults(migrated.links[0].type === "file", "Legacy rows must reopen with the real material links.");

  const quizScan = await beginCanvasResults(testQuiz, true);
  const reused = await beginMaterialExtraction(testQuiz, quizScan.token, source);
  assertResults(reused.extracted?.segments[0].text === "Photosynthesis" && reused.extracted.segments[0].page === 35
    && reused.extracted.coverage.noText.join() === "3", "Location and coverage must survive restart across targets.");
  const sharedSlides = await beginMaterialExtraction(testQuiz, quizScan.token, officeSource);
  assertResults(sharedSlides.extracted?.segments[0].slide === 35
    && sharedSlides.extracted.segments[0].text === "Speaker notes" && sharedSlides.extracted.segments[0].ocr
    && sharedSlides.extracted.coverage.ocrLimited, "Indexed PowerPoint OCR must preserve its attribution across targets.");
  const changed = { ...source, version: "file-2" };
  const changedClaim = await beginMaterialExtraction(testQuiz, quizScan.token, changed);
  assertResults(changedClaim.token, "A changed file version must request fresh extraction.");
  await releaseMaterialExtraction(testQuiz, quizScan.token, changed, changedClaim.token);
  await releaseCanvasResults(testQuiz, quizScan.token);
  const otherScan = await beginCanvasResults(otherAccount, true);
  const isolated = await beginMaterialExtraction(otherAccount, otherScan.token, source);
  assertResults(isolated.token && !isolated.extracted, "The index must not share text across Canvas accounts.");
  await releaseMaterialExtraction(otherAccount, otherScan.token, source, isolated.token);
  await releaseCanvasResults(otherAccount, otherScan.token);

  const failed = await beginCanvasResults(testAssignment, true);
  try {
    await commitCanvasResults(testAssignment, failed.token, { ...original, links: [{ type: "file", id: "??" }] });
    throw new Error("An invalid refresh unexpectedly committed.");
  } catch (error) {
    assertResults(error.message === "Invalid material link.", error.message);
  }
  await releaseCanvasResults(testAssignment, failed.token);
  const { result: previous } = await beginCanvasResults(testAssignment, false);
  assertResults(previous.links.length === 2, "A failed refresh must preserve the previous results.");
  const refreshed = await completeScan(testAssignment, { ...empty, scannedAt: 200 });
  assertResults(refreshed.links.length === 0 && refreshed.scannedAt === 200, "A successful refresh must commit its replacement.");

  const cleared = await beginCanvasResults(testAssignment, true);
  await clearCourseResults(testAssignment);
  const afterClear = await beginCanvasResults(testAssignment, false);
  assertResults(!afterClear.result && afterClear.token, "Course clearing must remove cached results and pending claims.");
  const emptyIndex = await beginMaterialExtraction(testAssignment, afterClear.token, source);
  assertResults(emptyIndex.token && !emptyIndex.extracted, "Course clearing must remove indexed text.");
  await releaseMaterialExtraction(testAssignment, afterClear.token, source, emptyIndex.token);
  try {
    await commitCanvasResults(testAssignment, cleared.token, original);
    throw new Error("A cleared scan unexpectedly committed.");
  } catch (error) {
    assertResults(error.message === "This scan no longer owns the results record.", error.message);
  }
  await commitCanvasResults(testAssignment, afterClear.token, original);
  const rebuiltQuiz = await beginCanvasResults(testQuiz, false);
  assertResults(!rebuiltQuiz.result && rebuiltQuiz.token, "Course clearing must remove each target in scope.");
  await commitCanvasResults(testQuiz, rebuiltQuiz.token, original);
  for (const target of [otherAccount, otherCourse, otherOrigin]) {
    const { result } = await beginCanvasResults(target, false);
    assertResults(result.links.length === 0, "Course clearing must preserve other scopes.");
  }
}

const phase = new URL(location.href).searchParams.get("phase");
const outcome = document.querySelector("#outcome");
testResultsCache(phase).then(
  () => { outcome.textContent = `PASS ${phase}`; },
  (error) => { outcome.textContent = `FAIL ${phase} ${error.message}`; },
);
