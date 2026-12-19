const canvasFileServiceOrigin = "https://inst-fs-iad-prod.inscloudgate.net";
const canvasFileDeliveryOrigin = "https://cdn.inst-fs-iad-prod.inscloudgate.net";
const maxMaterialDownloadMs = 4500;
const oversizedCanvasMaterial = Symbol("Canvas file exceeded the download limit");
const unavailableCanvasMaterial = Symbol("Canvas file is unavailable");

function canvasHostedFileUrl(origin, value) {
  if (typeof origin !== "string" || canvasUrl(origin)?.origin !== origin || typeof value !== "string") return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const tokens = url.searchParams.getAll("token");
  if (url.origin !== canvasFileServiceOrigin || url.username || url.password || url.hash || tokens.length !== 1 || !tokens[0]
    || !/^\/files\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[^/]+$/i.test(url.pathname)
    || [...url.searchParams.keys()].some((key) => key !== "token")) return null;
  return url;
}

function canvasFileDeliveryUrl(endpoint, location) {
  if (typeof location !== "string" || !location) return null;
  let url;
  try { url = new URL(location, endpoint); } catch { return null; }
  return url.origin === canvasFileDeliveryOrigin && !url.username && !url.password && !url.hash ? url : null;
}

async function readMaterialFileBytes(response, endpoint, format) {
  const limit = materialDownloadLimit(format);
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if ([403, 404, 410].includes(response.status)) {
    await response.body?.cancel();
    return unavailableCanvasMaterial;
  }
  if (!response.ok || response.redirected || response.url !== endpoint.href || !response.body
    || !(contentType === materialFileMimeTypes[format] || contentType === "application/octet-stream"
      || (format !== "pdf" && contentType === "application/zip"))) {
    await response.body?.cancel();
    return null;
  }
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body.cancel();
    return oversizedCanvasMaterial;
  }

  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return oversizedCanvasMaterial;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const validHeader = format === "pdf" ? new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-")
    : bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  return validHeader ? bytes : null;
}

function encodeCanvasMaterial(bytes) {
  let data = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    data += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(data);
}
