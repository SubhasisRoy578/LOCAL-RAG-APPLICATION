/**
 * Small local ZIP reader and writer. It stores files without compression so
 * backups need no extra library and no data leaves the browser.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const VERSION = 20;
const UTF8_FLAG = 0x0800;
const MAX_ENTRIES = 10_000;
const MAX_PATH_LENGTH = 400;
// 1 January 1980, the first date a ZIP archive can store.
const DOS_DATE = 0x0021;
const DOS_TIME = 0;

/** An error with a message that is safe to show to the user. */
export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

export interface ZipInputEntry {
  path: string;
  data: Uint8Array;
}

export interface ZipEntry {
  path: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function normalizePath(path: string): string {
  const clean = path.replace(/\\/g, '/');
  if (!clean || clean.length > MAX_PATH_LENGTH) {
    throw new ZipError('A file path in the ZIP archive is empty or too long.');
  }
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) {
    throw new ZipError(`The ZIP archive has an unsafe file path: ${clean}`);
  }
  if (clean.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new ZipError(`The ZIP archive has an unsafe file path: ${clean}`);
  }
  return clean;
}

/** Build a ZIP archive from files. Every file is stored without compression. */
export function createZip(entries: ZipInputEntry[]): Uint8Array {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ZipError('A ZIP archive needs at least one file.');
  }
  if (entries.length > MAX_ENTRIES) {
    throw new ZipError('The ZIP archive has too many files.');
  }

  const seen = new Set<string>();
  const prepared = entries.map((entry) => {
    const path = normalizePath(entry.path);
    if (seen.has(path)) {
      throw new ZipError(`The ZIP archive has two files with the same path: ${path}`);
    }
    seen.add(path);
    if (!(entry.data instanceof Uint8Array)) {
      throw new ZipError(`The data for ${path} is not valid file data.`);
    }
    return {
      path,
      name: encoder.encode(path),
      data: entry.data,
      crc: crc32(entry.data),
    };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const item of prepared) {
    localSize += 30 + item.name.length + item.data.length;
    centralSize += 46 + item.name.length;
  }
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let offset = 0;
  const localOffsets: number[] = [];

  for (const item of prepared) {
    localOffsets.push(offset);
    view.setUint32(offset, LOCAL_SIGNATURE, true);
    view.setUint16(offset + 4, VERSION, true);
    view.setUint16(offset + 6, UTF8_FLAG, true);
    view.setUint16(offset + 8, 0, true);
    view.setUint16(offset + 10, DOS_TIME, true);
    view.setUint16(offset + 12, DOS_DATE, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.data.length, true);
    view.setUint32(offset + 22, item.data.length, true);
    view.setUint16(offset + 26, item.name.length, true);
    view.setUint16(offset + 28, 0, true);
    offset += 30;
    out.set(item.name, offset);
    offset += item.name.length;
    out.set(item.data, offset);
    offset += item.data.length;
  }

  const centralOffset = offset;
  for (let index = 0; index < prepared.length; index += 1) {
    const item = prepared[index];
    view.setUint32(offset, CENTRAL_SIGNATURE, true);
    view.setUint16(offset + 4, VERSION, true);
    view.setUint16(offset + 6, VERSION, true);
    view.setUint16(offset + 8, UTF8_FLAG, true);
    view.setUint16(offset + 10, 0, true);
    view.setUint16(offset + 12, DOS_TIME, true);
    view.setUint16(offset + 14, DOS_DATE, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.data.length, true);
    view.setUint32(offset + 24, item.data.length, true);
    view.setUint16(offset + 28, item.name.length, true);
    view.setUint16(offset + 30, 0, true);
    view.setUint16(offset + 32, 0, true);
    view.setUint16(offset + 34, 0, true);
    view.setUint16(offset + 36, 0, true);
    view.setUint32(offset + 38, 0, true);
    view.setUint32(offset + 42, localOffsets[index], true);
    offset += 46;
    out.set(item.name, offset);
    offset += item.name.length;
  }

  const centralSizeActual = offset - centralOffset;
  view.setUint32(offset, END_SIGNATURE, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralSizeActual, true);
  view.setUint32(offset + 16, centralOffset, true);
  view.setUint16(offset + 20, 0, true);

  return out;
}

function findEndOffset(view: DataView, length: number): number {
  const minimum = Math.max(0, length - 22 - 0xffff);
  for (let offset = length - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) === END_SIGNATURE) return offset;
  }
  return -1;
}

/**
 * Read every file of a ZIP archive. Only stored (uncompressed) files are
 * supported. Damaged files and unsafe paths stop the read with a clear error.
 */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) {
    throw new ZipError('This file is not a ZIP archive.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endOffset = findEndOffset(view, bytes.length);
  if (endOffset < 0) {
    throw new ZipError('This file is not a ZIP archive or it is damaged.');
  }
  const entryCount = view.getUint16(endOffset + 10, true);
  const centralSize = view.getUint32(endOffset + 12, true);
  const centralOffset = view.getUint32(endOffset + 16, true);
  if (entryCount === 0) {
    throw new ZipError('The ZIP archive is empty.');
  }
  if (entryCount > MAX_ENTRIES) {
    throw new ZipError('The ZIP archive has too many files.');
  }
  if (centralOffset + centralSize > bytes.length || centralOffset + centralSize > endOffset) {
    throw new ZipError('The ZIP archive is damaged: its file list is out of bounds.');
  }

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > centralOffset + centralSize) {
      throw new ZipError('The ZIP archive is damaged: a file record is incomplete.');
    }
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new ZipError('The ZIP archive is damaged: a file record is not valid.');
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    offset += 46;
    if (offset + nameLength + extraLength + commentLength > centralOffset + centralSize) {
      throw new ZipError('The ZIP archive is damaged: a file name is out of bounds.');
    }
    const nameBytes = bytes.subarray(offset, offset + nameLength);
    const path = normalizePath(decoder.decode(nameBytes));
    offset += nameLength + extraLength + commentLength;

    if (flags & 0x0001) {
      throw new ZipError('The ZIP archive is encrypted and cannot be read.');
    }
    if (method !== 0) {
      throw new ZipError('The ZIP archive uses compression, which is not supported.');
    }
    if (compressedSize !== size) {
      throw new ZipError('The ZIP archive is damaged: file sizes do not match.');
    }
    if (localOffset + 30 > bytes.length) {
      throw new ZipError('The ZIP archive is damaged: a file starts out of bounds.');
    }
    if (view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
      throw new ZipError('The ZIP archive is damaged: a file header is not valid.');
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) {
      throw new ZipError('The ZIP archive is damaged: a file is incomplete.');
    }
    const data = bytes.slice(dataStart, dataEnd);
    if (crc32(data) !== crc) {
      throw new ZipError(`The ZIP archive is damaged: the checksum for ${path} is not correct.`);
    }
    if (seen.has(path)) {
      throw new ZipError(`The ZIP archive has two files with the same path: ${path}`);
    }
    seen.add(path);
    entries.push({ path, data });
  }
  return entries;
}
