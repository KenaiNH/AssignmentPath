# Local semantic pilot assets

- The Transformers.js 3.8.1 browser bundle and its packaged ONNX Runtime Web assets are from `@huggingface/transformers@3.8.1`. The runtime version is `1.22.0-dev.20250409-89f8206ba4`.
- The MiniLM model and tokenizer come from [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/cb3d680149bf9a3209564e1b27ab3bb355b65707), under Apache 2.0. The quantized ONNX file has SHA-256 `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`.
- The extension's worker loads the model, tokenizer, and WASM files from this directory. It disables loading models from remote sources.
