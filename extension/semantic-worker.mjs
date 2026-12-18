import { env, pipeline } from "./vendor/semantic/transformers.min.mjs";

const assets = new URL("./vendor/semantic/", import.meta.url);
const embeddingWidth = 384;
const maxCachedVectors = 640;
const batchSize = 8;
const cache = new Map();
const encoder = new TextEncoder();
let cacheScope;
let model;

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.useBrowserCache = false;
env.localModelPath = assets.href;
Object.assign(env.backends.onnx.wasm, {
  numThreads: 1,
  proxy: false,
  wasmPaths: {
    mjs: new URL("ort-wasm-simd-threaded.jsep.mjs", assets).href,
    wasm: new URL("ort-wasm-simd-threaded.jsep.wasm", assets).href,
  },
});

async function fingerprint(text) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function scoreSections({ scope, query, sections }) {
  if (cacheScope !== scope) {
    cache.clear();
    cacheScope = scope;
  }

  const inputs = [query, ...sections];
  const keys = await Promise.all(inputs.map(fingerprint));
  const vectors = new Map();
  const missing = new Map();
  for (const [index, key] of keys.entries()) {
    const cached = cache.get(key);
    if (cached) vectors.set(key, cached);
    else missing.set(key, inputs[index]);
  }
  if (missing.size) {
    model ??= await pipeline("feature-extraction", "all-minilm-l6-v2", { device: "wasm", dtype: "q8" });
    model.tokenizer.model_max_length = 128;
    const entries = [...missing];
    for (let index = 0; index < entries.length; index += batchSize) {
      const batch = entries.slice(index, index + batchSize);
      const tensor = await model(batch.map(([, value]) => value), { pooling: "mean", normalize: true });
      try {
        if (tensor.dims[0] !== batch.length || tensor.dims[1] !== embeddingWidth) throw new Error("Unexpected embedding shape.");
        batch.forEach(([key], row) => {
          const vector = tensor.data.slice(row * embeddingWidth, (row + 1) * embeddingWidth);
          if (cache.size >= maxCachedVectors) cache.delete(cache.keys().next().value);
          cache.set(key, vector);
          vectors.set(key, vector);
        });
      } finally {
        tensor.dispose();
      }
    }
  }

  const queryVector = vectors.get(keys[0]);
  return keys.slice(1).map((key) => {
    const vector = vectors.get(key);
    let score = 0;
    for (let index = 0; index < embeddingWidth; index += 1) score += queryVector[index] * vector[index];
    return Math.max(0, Math.min(1, score));
  });
}

self.addEventListener("message", async ({ data }) => {
  try {
    self.postMessage({ scores: await scoreSections(data) });
  } catch {
    self.postMessage({ failed: true });
  }
});
