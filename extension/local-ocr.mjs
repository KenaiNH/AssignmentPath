import { lectureLocations } from "./lecture-locations.mjs";

const assets = new URL("./vendor/ocr/", import.meta.url);
const maxOcrLocations = 6;
const ocrTimeoutMs = 6000;
export const maxOcrImageSide = 1800;
let ocrInProgress = false;

// Use the bundled Tesseract 6.0.1 worker protocol so a hung initialization can be terminated too.
function startOcrWorker(signal) {
  const worker = new Worker(new URL("worker.min.js", assets));
  let lastJob = 0;

  function run(action, payload, transfer = []) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const jobId = String(++lastJob);
      function finish(callback, value) {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        signal.removeEventListener("abort", onAbort);
        callback(value);
      }
      function onMessage({ data }) {
        if (data?.jobId !== jobId || data.action !== action) return;
        if (data.status === "resolve") finish(resolve, data.data);
        if (data.status === "reject") finish(reject, new Error("Local OCR failed."));
      }
      function onError(event) {
        event.preventDefault();
        finish(reject, new Error("Local OCR worker failed."));
      }
      function onAbort() {
        finish(reject, signal.reason);
      }
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        worker.postMessage({ workerId: "local-ocr", jobId, action, payload }, transfer);
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  return {
    async initialize() {
      await run("load", { options: { lstmOnly: true, corePath: assets.href } });
      await run("loadLanguage", { langs: ["eng"], options: {
        langPath: assets.href, cacheMethod: "none", gzip: true, lstmOnly: true,
      } });
      await run("initialize", { langs: ["eng"], oem: 1, config: {} });
    },
    async recognize(blob) {
      const image = new Uint8Array(await blob.arrayBuffer());
      const result = await run("recognize", {
        image, options: { tessedit_pageseg_mode: "3", user_defined_dpi: "150" }, output: { text: true },
      }, [image.buffer]);
      const text = result?.text?.trim() ?? "";
      return result?.confidence >= 55 && /\p{L}{2,}/u.test(text) ? text : "";
    },
    stop: () => worker.terminate(),
  };
}

export async function recoverLectureOcr(extraction, { locator, locations, render, textLimit }) {
  if (!locations.length) return extraction;
  const { segments, coverage } = extraction;
  if (ocrInProgress) {
    coverage.ocrRetry = true;
    return extraction;
  }

  ocrInProgress = true;
  const signal = AbortSignal.timeout(ocrTimeoutMs);
  let engine;
  const selected = lectureLocations(locations.length, maxOcrLocations);
  if (selected.length < locations.length) coverage.ocrLimited = true;
  const readable = new Map(segments.map((segment) => [segment[locator], segment]));
  try {
    for (const slot of selected) {
      signal.throwIfAborted();
      const location = locations[slot - 1];
      const images = await render(location, signal);
      if (!images.length) continue;
      if (!engine) {
        engine = startOcrWorker(signal);
        await engine.initialize();
      }

      const native = readable.get(location);
      // Preserve speaker notes and only add text that fits the existing location budget.
      let text = native ? `${native.text}\n` : "";
      let recovered = false;
      for (const image of images) {
        if (text.length >= textLimit) break;
        const recognized = await engine.recognize(image);
        if (!recognized) continue;
        const addition = `${recovered ? "\n" : ""}${recognized}`;
        extraction.truncated ||= text.length + addition.length > textLimit;
        text += addition.slice(0, textLimit - text.length);
        recovered = true;
      }
      if (recovered) readable.set(location, { [locator]: location, text: text.trim(), ocr: true });
    }
  } catch {
    coverage.ocrRetry = true;
  } finally {
    engine?.stop();
    ocrInProgress = false;
  }
  extraction.segments = [...readable.values()].sort((first, second) => first[locator] - second[locator]);
  coverage.noText = coverage.noText.filter((location) => !readable.has(location));
  return extraction;
}
