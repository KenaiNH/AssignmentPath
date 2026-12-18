let worker;
let scoring = false;
const semanticTimeoutMs = 20000;

export async function scoreLocalSemantic(scope, query, sections) {
  if (scoring) throw new Error("Semantic comparison is already running.");
  scoring = true;
  try {
    worker ??= new Worker(new URL("semantic-worker.mjs", import.meta.url), { type: "module" });
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        clearTimeout(timeout);
        if (data?.failed) reject(new Error("The local model failed."));
        else resolve(data?.scores);
      };
      worker.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("The local model worker failed."));
      };
      const timeout = setTimeout(() => reject(new DOMException("The local model timed out.", "TimeoutError")), semanticTimeoutMs);
      try {
        worker.postMessage({ scope, query, sections });
      } catch (error) {
        clearTimeout(timeout);
        reject(error);
      }
    });
  } catch (error) {
    worker?.terminate();
    worker = undefined;
    throw error;
  } finally {
    scoring = false;
  }
}
