const materialLeaseMs = 15000;
function indexedMaterialLink(link, source, target) {
  if (!link || link.type !== source.type || (link.type === "file" && link.id !== source.id) || !materialPath(link, target.courseId)
    || typeof link.label !== "string" || !link.label.trim()) return undefined;
  return { type: link.type, id: link.id, label: link.label.trim().slice(0, 300) };
}

async function withMaterialRecord(target, scanToken, source, update) {
  if (!source || !["page", "file"].includes(source.type) || typeof source.id !== "string" || !canvasId(source.id)
    || (source.type === "page" ? source.format !== "page" : !Object.hasOwn(materialFileMimeTypes, source.format))
    || typeof source.version !== "string" || !source.version || source.version.length > 120) {
    throw new Error("Invalid material index key.");
  }
  return updateCacheStores([resultsStore, materialIndexStore], (transaction, finish, abort) => {
    const resultRequest = transaction.objectStore(resultsStore).get(resultsKey(target));
    const index = transaction.objectStore(materialIndexStore);
    const scope = { origin: target.origin, userId: target.userId, courseId: target.courseId, type: source.type, id: source.id };
    const key = materialKeyPath.map((field) => scope[field]);
    const materialRequest = index.get(key);
    materialRequest.onsuccess = () => {
      try {
        requireResultsClaim(resultRequest.result, scanToken);
        finish(update(index, materialRequest.result ?? scope, key));
      } catch (error) {
        abort(error);
      }
    };
  });
}

function beginMaterialExtraction(target, scanToken, source) {
  return withMaterialRecord(target, scanToken, source, (index, saved) => {
    if (saved.extractor === materialExtractorVersions[source.format] && saved.version === source.version && saved.extracted) {
      const link = indexedMaterialLink(source.link, source, target);
      if (link && (saved.link?.id !== link.id || saved.link?.label !== link.label)) index.put({ ...saved, link });
      return { extracted: saved.extracted };
    }
    if (saved.claim?.expiresAt > Date.now()) return { busy: true };

    const token = crypto.randomUUID();
    index.put({ ...saved, claim: { token, format: source.format, version: source.version, expiresAt: Date.now() + materialLeaseMs } });
    return { token };
  });
}

function commitMaterialExtraction(target, scanToken, source, token, extraction) {
  return withMaterialRecord(target, scanToken, source, (index, saved) => {
    if (!token || saved.claim?.token !== token || saved.claim.format !== source.format
      || saved.claim.version !== source.version || saved.claim.expiresAt <= Date.now()) {
      throw new Error("This scan no longer owns the material record.");
    }
    const locator = source.format === "pdf" ? "page" : source.format === "pptx" ? "slide" : null;
    const segmentLimit = locator ? maxLectureLocations : 1;
    if (!Array.isArray(extraction?.segments) || extraction.segments.length > segmentLimit
      || typeof extraction.truncated !== "boolean") throw new Error("Invalid extracted material.");

    let coverage;
    if (locator) {
      const { total, noText, hidden, timedOut, ocrLimited, ocrRetry } = extraction.coverage ?? {};
      if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(noText) || !Number.isInteger(hidden)
        || hidden < 0 || (locator === "page" && hidden !== 0) || timedOut !== false
        || (ocrLimited != null && typeof ocrLimited !== "boolean") || ocrRetry) {
        throw new Error("Invalid lecture coverage.");
      }
      const inspected = extraction.segments.length + noText.length + hidden;
      if (inspected > Math.min(total, maxLectureLocations) || (inspected < total && !extraction.truncated)) {
        throw new Error("Invalid lecture coverage.");
      }
      const locations = [...noText, ...extraction.segments.map((segment) => segment?.[locator])];
      if (new Set(locations).size !== locations.length
        || locations.some((number) => !Number.isSafeInteger(number) || number < 1 || number > total)) {
        throw new Error("Invalid lecture location.");
      }
      coverage = { total, noText, hidden, timedOut, ...(ocrLimited && { ocrLimited }) };
    }

    let textLength = 0;
    const segments = extraction.segments.map((segment) => {
      const { text, ocr } = segment;
      if (typeof text !== "string" || (locator && (!text.trim() || text.length > maxLectureLocationText))) {
        throw new Error("Invalid extracted content segment.");
      }
      if (ocr != null && (typeof ocr !== "boolean" || !locator)) throw new Error("Invalid OCR marker.");
      textLength += text.length;
      return locator ? { text, [locator]: segment[locator], ...(ocr && { ocr }) } : { text };
    });
    if (!locator && textLength > maxMaterialText) throw new Error("Extracted content exceeds the material index size limit.");

    delete saved.claim;
    const link = indexedMaterialLink(source.link, source, target) ?? saved.link;
    index.put({ ...saved, version: source.version, format: source.format, extractor: materialExtractorVersions[source.format],
      ...(link && { link }), extracted: { segments, truncated: extraction.truncated, ...(coverage && { coverage }) } });
  });
}

async function readCourseMaterialIndex(target) {
  const scope = [target.origin, target.userId, target.courseId];
  const range = IDBKeyRange.bound(scope, [...scope, []]);
  return updateCacheStores([resultsStore, materialIndexStore], (transaction, finish, abort) => {
    const saved = transaction.objectStore(resultsStore).get(resultsKey(target));
    const request = transaction.objectStore(materialIndexStore).openCursor(range);
    const materials = [];
    let visited = 0;
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return finish({ materials, limited: false });
      if (materials.length === maxCourseSearchMaterials || visited >= maxCourseSearchMaterials * 4) {
        return finish({ materials, limited: true });
      }
      try {
        visited += 1;
        const entry = cursor.value;
        // Earlier index entries may lack a link. A saved file result still supplies a stable label.
        const fallback = entry.type === "file" && saved.result?.links?.find(({ type, id }) => type === "file" && id === entry.id);
        const link = indexedMaterialLink(entry.link ?? fallback, entry, target);
        const format = entry.format ?? Object.keys(materialExtractorVersions)
          .find((candidate) => materialExtractorVersions[candidate] === entry.extractor);
        if (link && format && entry.extractor === materialExtractorVersions[format] && entry.extracted?.segments?.length) {
          materials.push({ link, format, extraction: entry.extracted });
        }
        cursor.continue();
      } catch (error) {
        abort(error);
      }
    };
  }, "readonly");
}

function releaseMaterialExtraction(target, scanToken, source, token) {
  return withMaterialRecord(target, scanToken, source, (index, saved, key) => {
    if (!token || saved.claim?.token !== token) return;
    delete saved.claim;
    if (saved.extracted) index.put(saved);
    else index.delete(key);
  });
}
