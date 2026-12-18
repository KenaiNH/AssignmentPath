import { maxOcrImageSide } from "./local-ocr.mjs";

const maxDecodedPixels = 8000000;

function imageDimensions(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
    && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    return { width: view.getUint32(16), height: view.getUint32(20), type: "image/png" };
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let cursor = 2; cursor + 4 <= bytes.length;) {
    if (bytes[cursor++] !== 0xff) break;
    if (bytes[cursor] === 0xff) continue;
    const marker = bytes[cursor++];
    const length = view.getUint16(cursor);
    if (marker === 0xda || length < 2 || cursor + length > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      return { width: view.getUint16(cursor + 5), height: view.getUint16(cursor + 3), type: "image/jpeg" };
    }
    cursor += length;
  }
  return null;
}

export async function renderOfficeOcrImage(bytes, crop, signal) {
  const source = imageDimensions(bytes);
  if (!source || !source.width || !source.height || source.width * source.height > maxDecodedPixels) return null;
  const x = Math.round(source.width * crop.left);
  const y = Math.round(source.height * crop.top);
  const width = source.width - x - Math.round(source.width * crop.right);
  const height = source.height - y - Math.round(source.height * crop.bottom);
  if (width < 24 || height < 24) return null;

  const scale = Math.min(1, maxOcrImageSide / Math.max(width, height));
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: source.type }), x, y, width, height, {
    imageOrientation: "none", resizeWidth: outWidth, resizeHeight: outHeight, resizeQuality: "high",
  });
  try {
    signal.throwIfAborted();
    const canvas = new OffscreenCanvas(outWidth, outHeight);
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#fff";
    context.fillRect(0, 0, outWidth, outHeight);
    context.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob();
  } finally {
    bitmap.close();
  }
}
