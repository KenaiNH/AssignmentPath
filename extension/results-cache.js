const resultsDatabase = "assignmentpath";
const resultsDatabaseVersion = 2;
const resultsSchemaVersion = 1;
const resultsStore = "assignmentResults";
const materialIndexStore = "materialIndex";
const resultsKeyPath = ["origin", "userId", "courseId", "targetType", "targetId"];
const materialKeyPath = ["origin", "userId", "courseId", "type", "id"];
const discoveryLeaseMs = 60000;

function resultsKey(target) {
  return resultsKeyPath.map((field) => target[field]);
}

function openResultsDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(resultsDatabase, resultsDatabaseVersion);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(resultsStore)) {
        request.result.createObjectStore(resultsStore, { keyPath: resultsKeyPath });
      }
      if (!request.result.objectStoreNames.contains(materialIndexStore)) {
        request.result.createObjectStore(materialIndexStore, { keyPath: materialKeyPath });
      }
    };
    request.onerror = () => reject(request.error);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Results database upgrade blocked."));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

async function updateCacheStores(stores, update, mode = "readwrite") {
  const database = await openResultsDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, mode, mode === "readwrite" ? { durability: "strict" } : undefined);
      let failure;
      function abort(error) {
        failure = error;
        transaction.abort();
      }
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("Results transaction aborted."));
      let value;
      transaction.oncomplete = () => resolve(value);
      try {
        update(transaction, (result) => { value = result; }, abort);
      } catch (error) {
        abort(error);
      }
    });
  } finally {
    database.close();
  }
}

function updateResultsStore(update) {
  return updateCacheStores([resultsStore], (transaction, finish, abort) => {
    update(transaction.objectStore(resultsStore), finish, abort);
  });
}

function requireResultsClaim(saved, token) {
  if (!token || saved?.claim?.token !== token || saved.claim.expiresAt <= Date.now()) {
    throw new Error("This scan no longer owns the results record.");
  }
}

function normalizeScanDetails(details, wider = false) {
  if (!details || typeof details !== "object" || (wider && !widerScanStates.includes(details.state))) return undefined;
  function counts(value, keys, limit) {
    const entries = keys.map((key) => [key, value?.[key] ?? 0]);
    if (entries.some(([, count]) => !Number.isSafeInteger(count) || count < 0 || count > limit)) return null;
    return Object.fromEntries(entries);
  }
  const files = counts(details.files, materialScanOutcomes, 200);
  const lectureKeys = ["checked", "noText", "skipped", "hidden", "sampledOut", "timedOut"];
  const pdf = counts(details.pdf, lectureKeys, Number.MAX_SAFE_INTEGER);
  const slides = counts(details.slides, lectureKeys, Number.MAX_SAFE_INTEGER);
  if (!files || [pdf, slides].some((unit) => !unit || unit.noText > unit.checked
    || unit.sampledOut + unit.timedOut > unit.skipped)) return undefined;
  return { files, pdf, slides, ...(wider ? { state: details.state } : {
    discoveryLimited: details.discoveryLimited === true,
    modulesUnavailable: details.modulesUnavailable === true,
    filesUnavailable: details.filesUnavailable === true,
  }) };
}

function normalizeResults(target, result) {
  const { links, scannedAt, coverage, rankingVersion } = result;
  if (!Number.isSafeInteger(scannedAt) || scannedAt <= 0 || scannedAt > 8640000000000000
    || !["complete", "limited"].includes(coverage) || typeof rankingVersion !== "string"
    || !rankingVersion || !Array.isArray(links)) {
    throw new Error("Invalid completed results.");
  }

  const materials = links.map((link) => {
    if (!materialPath(link, target.courseId) || link.type === "sample" || typeof link.label !== "string"
      || !link.label.trim() || typeof link.reason !== "string") {
      throw new Error("Invalid material link.");
    }
    const { type, id, label, reason } = link;
    const pdfPages = type === "file" ? materialPdfPages(link.pdfPages) : [];
    return { type, id, label, reason, ...(pdfPages.length && { pdfPages }),
      ...(canvasMaterialSources.includes(link.source) && { source: link.source }),
      ...(link.contentMatch === true && { contentMatch: true }) };
  });
  const scan = normalizeScanDetails(result.scan);
  const widerScan = normalizeScanDetails(result.widerScan, true);
  return { links: materials, scannedAt, coverage, rankingVersion, ...(scan && { scan }), ...(widerScan && { widerScan }) };
}

function withResultsRecord(target, update) {
  return updateResultsStore((store, finish, abort) => {
    const key = resultsKey(target);
    const request = store.get(key);
    request.onsuccess = () => {
      try {
        const saved = request.result ?? { ...target, schemaVersion: resultsSchemaVersion };
        if (saved.schemaVersion !== resultsSchemaVersion) throw new Error("Unknown results schema.");
        finish(update(saved, store, key));
      } catch (error) {
        abort(error);
      }
    };
  });
}

function beginCanvasResults(target, refresh) {
  return withResultsRecord(target, (saved, store) => {
    const result = saved.links && saved.rankingVersion !== "sample-1" ? normalizeResults(target, saved) : undefined;
    if (result && !refresh) return { result };
    if (saved.claim?.expiresAt > Date.now()) return { result, busy: true };

    const token = crypto.randomUUID();
    // Keep the completed result while a new scan runs outside the transaction.
    store.put({ ...saved, claim: { token, expiresAt: Date.now() + discoveryLeaseMs } });
    return { result, token };
  });
}

function commitCanvasResults(target, token, result) {
  return withResultsRecord(target, (saved, store) => {
    requireResultsClaim(saved, token);
    const completed = normalizeResults(target, result);
    store.put({ ...target, ...completed, schemaVersion: resultsSchemaVersion });
    return completed;
  });
}

function releaseCanvasResults(target, token) {
  return withResultsRecord(target, (saved, store, key) => {
    if (!token || saved.claim?.token !== token) return;
    delete saved.claim;
    if (saved.links) store.put(saved);
    else store.delete(key);
  });
}

function clearCourseResults(target) {
  const course = resultsKey(target).slice(0, 3);
  // String key components sort before arrays, so the upper bound ends after this course's keys.
  const range = IDBKeyRange.bound(course, [...course, []]);
  return updateCacheStores([resultsStore, materialIndexStore], (transaction) => {
    transaction.objectStore(resultsStore).delete(range);
    transaction.objectStore(materialIndexStore).delete(range);
  });
}

function verifiedResultsTarget(source, target) {
  const route = canvasRoute(source);
  if (!route || route.moduleItem || target?.origin !== source.origin || target.courseId !== route.courseId
    || !canvasId(target.courseId) || typeof target.userId !== "string" || !canvasId(target.userId)
    || typeof target.targetId !== "string" || !canvasId(target.targetId)) return null;

  const { origin, userId, courseId, targetType, targetId } = target;
  if (targetType === "assignment" && route.resource === "assignments" && targetId === route.targetId
    || targetType === "quiz" && (route.resource === "assignments" || targetId === route.targetId)) {
    return { origin, userId, courseId, targetType, targetId };
  }
  return null;
}
