const encoder = new TextEncoder();

function checksum(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipHeader(length, fields32, fields16) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  for (const [offset, value] of fields32) view.setUint32(offset, value, true);
  for (const [offset, value] of fields16) view.setUint16(offset, value, true);
  return bytes;
}

export async function officeZipFixture(entries) {
  const local = [];
  const central = [];
  let position = 0;
  for (const entry of entries) {
    const { name, content, compressed = false, declaredSize } = entry;
    const text = content instanceof Uint8Array ? content : encoder.encode(content);
    const filename = encoder.encode(name);
    const method = compressed ? 8 : 0;
    const payload = compressed ? new Uint8Array(await new Response(new Blob([text]).stream()
      .pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()) : text;
    const crc = entry.checksum ?? checksum(text);
    const size = declaredSize ?? text.length;
    local.push(zipHeader(30,
      [[0, 0x04034b50], [14, crc], [18, payload.length], [22, size]],
      [[4, 20], [6, 0x800], [8, method], [26, filename.length]]), filename, payload);
    central.push(zipHeader(46,
      [[0, 0x02014b50], [16, crc], [20, payload.length], [24, size], [42, position]],
      [[4, 20], [6, 20], [8, 0x800], [10, method], [28, filename.length]]), filename);
    position += 30 + filename.length + payload.length;
  }
  const centralSize = central.reduce((total, entry) => total + entry.length, 0);
  const end = zipHeader(22, [[0, 0x06054b50], [12, centralSize], [16, position]], [[8, entries.length], [10, entries.length]]);
  return new Uint8Array(await new Blob([...local, ...central, end]).arrayBuffer());
}
