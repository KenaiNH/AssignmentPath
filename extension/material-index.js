const materialLeaseMs = 15000;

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
    const segmentLimit = source.format === "pdf" ? maxPdfPages : source.format === "pptx" ? maxPowerPointSlides : 1;
    if (!Array.isArray(extraction?.segments) || extraction.segments.length > segmentLimit
      || typeof extraction.truncated !== "boolean") throw new Error("Invalid extracted material.");

    let textLength = 0;
    const segments = extraction.segments.map((segment) => {
      const { text } = segment;
      const number = locator ? segment[locator] : undefined;
      if (typeof text !== "string" || (locator && !(Number.isInteger(number) && number > 0 && number <= segmentLimit))) {
        throw new Error("Invalid extracted content segment.");
      }
      textLength += text.length;
      return locator ? { text, [locator]: number } : { text };
    });
    if (textLength > maxMaterialText) throw new Error("Extracted content exceeds the material index size limit.");

    delete saved.claim;
    index.put({ ...saved, version: source.version, extractor: materialExtractorVersions[source.format],
      extracted: { segments, truncated: extraction.truncated } });
  });
}

function releaseMaterialExtraction(target, scanToken, source, token) {
  return withMaterialRecord(target, scanToken, source, (index, saved, key) => {
    if (!token || saved.claim?.token !== token) return;
    delete saved.claim;
    if (saved.extracted) index.put(saved);
    else index.delete(key);
  });
}
