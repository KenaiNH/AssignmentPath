const maxArchiveEntries = 1024;
const maxOfficePartBytes = 1024 * 1024;
const maxOfficeExpandedBytes = 3 * 1024 * 1024;
const endOfDirectorySignature = 0x06054b50;
const centralHeaderSignature = 0x02014b50;
const localHeaderSignature = 0x04034b50;
const nameDecoder = new TextDecoder("utf-8", { fatal: true });

export class OfficeZipLimitError extends Error {}

const crc32Table = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function crc32(bytes) {
  let checksum = 0xffffffff;
  for (const byte of bytes) checksum = (checksum >>> 8) ^ crc32Table[(checksum ^ byte) & 0xff];
  return (checksum ^ 0xffffffff) >>> 0;
}

export function openOfficeZip(bytes, signal) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at) => view.getUint16(at, true);
  const u32 = (at) => view.getUint32(at, true);
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 0xffff);
  while (end >= earliest && (u32(end) !== endOfDirectorySignature || end + 22 + u16(end + 20) !== bytes.length)) end -= 1;
  if (end < earliest || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) {
    throw new Error("Office archive has no supported central directory.");
  }

  const count = u16(end + 10);
  if (count > maxArchiveEntries) throw new OfficeZipLimitError("Office archive has too many entries.");
  const directory = u32(end + 16);
  if (directory + u32(end + 12) !== end) throw new Error("Invalid Office archive directory size.");
  const entries = new Map();
  let position = directory;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > end || u32(position) !== centralHeaderSignature) throw new Error("Invalid Office archive entry.");
    const nameLength = u16(position + 28);
    const next = position + 46 + nameLength + u16(position + 30) + u16(position + 32);
    if (!nameLength || next > end || u16(position + 34)) throw new Error("Invalid Office archive entry name.");
    const name = nameDecoder.decode(bytes.subarray(position + 46, position + 46 + nameLength));
    if (entries.has(name)) throw new Error("Duplicate Office archive entry.");
    entries.set(name, {
      flags: u16(position + 8), method: u16(position + 10), checksum: u32(position + 16),
      compressedSize: u32(position + 20), size: u32(position + 24), offset: u32(position + 42),
    });
    position = next;
  }
  if (position !== end) throw new Error("Unexpected Office archive directory data.");

  let expandedBytes = 0;
  return {
    async read(name, readSignal = signal) {
      readSignal.throwIfAborted();
      const entry = entries.get(name);
      if (!entry) return null;
      const { flags, method, checksum, compressedSize, size, offset } = entry;
      if (size > maxOfficePartBytes || expandedBytes + size > maxOfficeExpandedBytes) {
        throw new OfficeZipLimitError("Office archive exceeds its expansion limit.");
      }
      if ((flags & 0x2041) || ![0, 8].includes(method) || offset + 30 > directory
        || u32(offset) !== localHeaderSignature || u16(offset + 6) !== flags || u16(offset + 8) !== method) {
        throw new Error("Unsupported Office archive compression or local header.");
      }
      const localNameEnd = offset + 30 + u16(offset + 26);
      const body = localNameEnd + u16(offset + 28);
      if (body + compressedSize > directory || nameDecoder.decode(bytes.subarray(offset + 30, localNameEnd)) !== name) {
        throw new Error("Invalid Office archive entry bounds.");
      }
      expandedBytes += size;
      const compressed = bytes.subarray(body, body + compressedSize);
      const content = method === 0 ? compressed : await inflateOfficePart(compressed, size, readSignal);
      if (content.length !== size || crc32(content) !== checksum) throw new Error("Invalid Office archive entry checksum or size.");
      return content;
    },
  };
}

async function inflateOfficePart(bytes, expectedSize, signal) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const output = new Uint8Array(expectedSize);
  let received = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.length > expectedSize - received) throw new Error("Office archive expands beyond its declared entry size.");
      output.set(value, received);
      received += value.length;
    }
    if (received !== expectedSize) throw new Error("Incomplete Office archive entry.");
    return output;
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}
