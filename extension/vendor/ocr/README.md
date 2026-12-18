# Bundled OCR assets

| File | Pinned source |
| --- | --- |
| `worker.min.js` and its license notice | `tesseract.js@6.0.1`, `dist/worker.min.js` and `dist/worker.min.js.LICENSE.txt` |
| `tesseract-core-lstm.wasm.js` and `tesseract-core-simd-lstm.wasm.js` | `tesseract.js-core@6.0.0` |
| `eng.traineddata.gz` | `@tesseract.js-data/eng@1.0.0`, `4.0.0_best_int/eng.traineddata.gz` |

The core scripts embed their WebAssembly binaries. Retain both LSTM builds so the pinned worker can select the compatible build. The Apache 2.0 license and notices are included alongside the assets.

The extension sets the worker's core and model paths to this directory. The engine runs entirely within the extension. When updating these packages, check the worker protocol used by `local-ocr.mjs` and run the OCR browser fixtures.
