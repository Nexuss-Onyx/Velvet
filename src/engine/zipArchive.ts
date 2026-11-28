export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a standard PKZIP archive using STORE (method 0) compression,
 * ideal for already-compressed JPEG images with zero native or external deps.
 */
export function buildZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const size = data.byteLength;

    // Local File Header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const lView = new DataView(localHeader.buffer);
    lView.setUint32(0, 0x04034b50, true); // signature
    lView.setUint16(4, 20, true); // version needed (2.0)
    lView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lView.setUint16(8, 0, true); // compression: STORE
    lView.setUint16(10, 0, true); // mod time
    lView.setUint16(12, 0x5421, true); // mod date
    lView.setUint32(14, crc, true);
    lView.setUint32(18, size, true); // compressed size
    lView.setUint32(22, size, true); // uncompressed size
    lView.setUint16(26, nameBytes.byteLength, true);
    lView.setUint16(28, 0, true); // extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    // Central Directory Header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cView = new DataView(centralHeader.buffer);
    cView.setUint32(0, 0x02014b50, true); // signature
    cView.setUint16(4, 20, true); // version made by
    cView.setUint16(6, 20, true); // version needed
    cView.setUint16(8, 0x0800, true); // UTF-8 flag
    cView.setUint16(10, 0, true); // compression: STORE
    cView.setUint16(12, 0, true); // mod time
    cView.setUint16(14, 0x5421, true); // mod date
    cView.setUint32(16, crc, true);
    cView.setUint32(20, size, true);
    cView.setUint32(24, size, true);
    cView.setUint16(28, nameBytes.byteLength, true);
    cView.setUint16(30, 0, true); // extra length
    cView.setUint16(32, 0, true); // comment length
    cView.setUint16(34, 0, true); // disk start
    cView.setUint16(36, 0, true); // internal attrs
    cView.setUint32(38, 0, true); // external attrs
    cView.setUint32(42, offset, true); // relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + size;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const part of centralParts) {
    centralDirSize += part.byteLength;
  }

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const eView = new DataView(eocd.buffer);
  eView.setUint32(0, 0x06054b50, true);
  eView.setUint16(4, 0, true); // disk number
  eView.setUint16(6, 0, true); // start disk
  eView.setUint16(8, entries.length, true);
  eView.setUint16(10, entries.length, true);
  eView.setUint32(12, centralDirSize, true);
  eView.setUint32(16, centralDirOffset, true);
  eView.setUint16(20, 0, true); // comment length

  const totalSize = centralDirOffset + centralDirSize + eocd.byteLength;
  const archive = new Uint8Array(totalSize);
  let writePos = 0;
  for (const part of localParts) {
    archive.set(part, writePos);
    writePos += part.byteLength;
  }
  for (const part of centralParts) {
    archive.set(part, writePos);
    writePos += part.byteLength;
  }
  archive.set(eocd, writePos);

  return archive;
}
