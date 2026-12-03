/**
 * Minimal zero-dependency ZIP builder (store mode) and reader (stored + deflate via
 * `DecompressionStream('deflate-raw')`), used for Modrinth `.mrpack` export and import.
 */

export interface ZipWriteEntry {
  name: string;
  data: Uint8Array;
}

export interface ReadZipOptions {
  /** Maximum uncompressed bytes allowed per entry (protects against zip bombs). */
  maxEntryBytes?: number;
}

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIR_HEADER = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DEFAULT_MAX_ENTRY_BYTES = 16 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ data[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimestamp(date: Date): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const dosTime =
    ((date.getUTCHours() & 0x1f) << 11) | ((date.getUTCMinutes() & 0x3f) << 5) | ((date.getUTCSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getUTCMonth() + 1) & 0x0f) << 5) | (date.getUTCDate() & 0x1f);
  return { time: dosTime, date: dosDate };
}

/** Builds a valid store-mode ZIP archive from `entries`. */
export function buildZip(entries: readonly ZipWriteEntry[], now = new Date()): Uint8Array {
  const { time, date } = dosTimestamp(now);
  const prepared = entries.map((entry) => {
    const normalizedName = entry.name.replace(/^\/+/, '');
    if (!normalizedName || normalizedName.includes('\\') || normalizedName.split('/').includes('..')) {
      throw new Error(`Invalid ZIP entry name: ${entry.name}`);
    }
    const nameBytes = encoder.encode(normalizedName);
    const checksum = crc32(entry.data);
    return { nameBytes, data: entry.data, checksum };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const item of prepared) {
    localSize += 30 + item.nameBytes.length + item.data.length;
    centralSize += 46 + item.nameBytes.length;
  }

  const totalSize = localSize + centralSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);

  const offsets: number[] = [];
  let cursor = 0;

  for (const item of prepared) {
    offsets.push(cursor);
    view.setUint32(cursor, LOCAL_FILE_HEADER, true);
    view.setUint16(cursor + 4, 20, true); // version needed: 2.0
    view.setUint16(cursor + 6, UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true); // method: store
    view.setUint16(cursor + 10, time, true);
    view.setUint16(cursor + 12, date, true);
    view.setUint32(cursor + 14, item.checksum, true);
    view.setUint32(cursor + 18, item.data.length, true);
    view.setUint32(cursor + 22, item.data.length, true);
    view.setUint16(cursor + 26, item.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true); // extra field length
    cursor += 30;
    output.set(item.nameBytes, cursor);
    cursor += item.nameBytes.length;
    output.set(item.data, cursor);
    cursor += item.data.length;
  }

  const centralOffset = cursor;
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    view.setUint32(cursor, CENTRAL_DIR_HEADER, true);
    view.setUint16(cursor + 4, 20, true); // version made by
    view.setUint16(cursor + 6, 20, true); // version needed
    view.setUint16(cursor + 8, UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true); // method: store
    view.setUint16(cursor + 12, time, true);
    view.setUint16(cursor + 14, date, true);
    view.setUint32(cursor + 16, item.checksum, true);
    view.setUint32(cursor + 20, item.data.length, true);
    view.setUint32(cursor + 24, item.data.length, true);
    view.setUint16(cursor + 28, item.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true); // extra length
    view.setUint16(cursor + 32, 0, true); // comment length
    view.setUint16(cursor + 34, 0, true); // disk number start
    view.setUint16(cursor + 36, 0, true); // internal attrs
    view.setUint32(cursor + 38, 0, true); // external attrs
    view.setUint32(cursor + 42, offsets[i], true);
    cursor += 46;
    output.set(item.nameBytes, cursor);
    cursor += item.nameBytes.length;
  }

  view.setUint32(cursor, EOCD_SIGNATURE, true);
  view.setUint16(cursor + 4, 0, true); // disk number
  view.setUint16(cursor + 6, 0, true); // central dir disk
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralSize, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true); // comment length

  return output;
}

interface CentralEntry {
  name: string;
  method: number;
  checksum: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function findEocd(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let pos = bytes.length - 22; pos >= minOffset; pos--) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        return pos;
      }
    }
  }
  throw new Error('Invalid ZIP archive: end of central directory not found');
}

function parseCentralDirectory(bytes: Uint8Array): CentralEntry[] {
  if (bytes.length < 22) {
    throw new Error('Invalid ZIP archive: file too small');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocd(bytes, view);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralSize = view.getUint32(eocdOffset + 12, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);

  if (centralOffset + centralSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: central directory out of bounds');
  }

  const entries: CentralEntry[] = [];
  let cursor = centralOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > centralOffset + centralSize) {
      throw new Error('Invalid ZIP archive: truncated central directory entry');
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER) {
      throw new Error('Invalid ZIP archive: corrupt central directory header');
    }

    const method = view.getUint16(cursor + 10, true);
    const checksum = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > centralOffset + centralSize) {
      throw new Error('Invalid ZIP archive: central directory entry exceeds bounds');
    }
    const name = decoder.decode(bytes.subarray(cursor + 46, nameEnd));
    entries.push({ name, method, checksum, compressedSize, uncompressedSize, localOffset });
    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

async function inflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser does not support DecompressionStream for deflated ZIP archives');
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(compressed)).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('ZIP entry exceeds maximum allowed uncompressed size');
      }
      chunks.push(value);
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function extractEntry(bytes: Uint8Array, entry: CentralEntry, maxBytes: number): Promise<Uint8Array> {
  if (entry.uncompressedSize > maxBytes) {
    throw new Error(`ZIP entry '${entry.name}' exceeds maximum allowed size`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.localOffset + 30 > bytes.length || view.getUint32(entry.localOffset, true) !== LOCAL_FILE_HEADER) {
    throw new Error(`Invalid local header for ZIP entry '${entry.name}'`);
  }
  const localNameLen = view.getUint16(entry.localOffset + 26, true);
  const localExtraLen = view.getUint16(entry.localOffset + 28, true);
  const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    throw new Error(`Truncated data for ZIP entry '${entry.name}'`);
  }

  const payload = bytes.subarray(dataStart, dataEnd);
  let data: Uint8Array;
  if (entry.method === 0) {
    data = payload.slice();
  } else if (entry.method === 8) {
    data = await inflateRaw(payload, maxBytes);
  } else {
    throw new Error(`Unsupported ZIP compression method ${entry.method} for '${entry.name}'`);
  }

  if (data.length !== entry.uncompressedSize) {
    throw new Error(`ZIP entry '${entry.name}' size mismatch`);
  }
  if (crc32(data) !== entry.checksum) {
    throw new Error(`ZIP entry '${entry.name}' failed CRC-32 check`);
  }
  return data;
}

/** Reads a single named entry from a ZIP archive without decompressing unrelated entries. */
export async function readZipEntry(
  bytes: Uint8Array,
  targetName: string,
  options: ReadZipOptions = {},
): Promise<Uint8Array | null> {
  const maxBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const entries = parseCentralDirectory(bytes);
  const normalizedTarget = targetName.replace(/^\/+/, '');
  const entry = entries.find((item) => item.name.replace(/^\/+/, '') === normalizedTarget);
  if (!entry) return null;
  return extractEntry(bytes, entry, maxBytes);
}

/** Reads all file entries of a ZIP archive into a map keyed by entry path. */
export async function readZip(bytes: Uint8Array, options: ReadZipOptions = {}): Promise<Map<string, Uint8Array>> {
  const maxBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const entries = parseCentralDirectory(bytes);
  const out = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    out.set(entry.name, await extractEntry(bytes, entry, maxBytes));
  }
  return out;
}
