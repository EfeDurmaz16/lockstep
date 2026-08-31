const SCRIPT = String.raw`import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const BLOCK = 512;
const FIXED_MTIME = 499162500;

function fail(message) {
  throw new Error("cannot canonicalize npm archive: " + message);
}

function readText(bytes, start, length) {
  const end = bytes.indexOf(0, start);
  const limit = end === -1 || end > start + length ? start + length : end;
  return bytes.subarray(start, limit).toString("utf8");
}

function readOctal(bytes, start, length, label) {
  const text = readText(bytes, start, length).trim();
  if (!/^[0-7]+$/.test(text)) fail("invalid " + label);
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) fail("invalid " + label);
  return value;
}

function parsePax(bytes) {
  const discardedMetadata = new Set(["atime", "ctime", "gid", "gname", "mtime", "uid", "uname"]);
  let offset = 0;
  let path;
  let size;
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset);
    if (space === -1) fail("invalid PAX record length");
    const lengthText = bytes.subarray(offset, space).toString("ascii");
    if (!/^[1-9][0-9]*$/.test(lengthText)) fail("invalid PAX record length");
    const length = Number.parseInt(lengthText, 10);
    const end = offset + length;
    if (!Number.isSafeInteger(length) || end > bytes.length || bytes[end - 1] !== 10) fail("invalid PAX record boundary");
    const record = bytes.subarray(space + 1, end - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals < 1) fail("invalid PAX record");
    const key = record.slice(0, equals);
    if (key === "path") {
      if (path !== undefined) fail("duplicate PAX path");
      path = record.slice(equals + 1);
    } else if (key === "size") {
      const value = record.slice(equals + 1);
      if (size !== undefined || !/^(?:0|[1-9][0-9]*)$/.test(value)) fail("invalid PAX size");
      size = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(size)) fail("invalid PAX size");
    } else if (!discardedMetadata.has(key)) {
      fail("unsupported PAX key " + JSON.stringify(key));
    }
    offset = end;
  }
  if (!path) fail("PAX header has no path");
  return { path, size };
}

function parseTar(bytes) {
  const entries = [];
  let offset = 0;
  let pendingPax;
  let sawTerminator = false;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) {
      if (bytes.length - offset < BLOCK * 2) fail("tar terminator is incomplete");
      if (!bytes.subarray(offset).every((byte) => byte === 0)) fail("nonzero data follows tar terminator");
      sawTerminator = true;
      break;
    }
    const storedChecksum = readOctal(header, 148, 8, "tar checksum");
    let checksum = 0;
    for (let index = 0; index < BLOCK; index += 1) {
      checksum += index >= 148 && index < 156 ? 32 : header[index];
    }
    if (checksum !== storedChecksum) fail("tar checksum mismatch");
    const namePart = readText(header, 0, 100);
    const prefix = readText(header, 345, 155);
    const headerName = prefix ? prefix + "/" + namePart : namePart;
    const type = header[156];
    const size = readOctal(header, 124, 12, "member size");
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) fail("truncated member " + headerName);
    if (type === 120) {
      if (pendingPax !== undefined) fail("consecutive PAX path headers");
      pendingPax = parsePax(bytes.subarray(dataStart, dataEnd));
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }
    if (type !== 0 && type !== 48) fail("unsupported member type for " + headerName);
    if (pendingPax?.size !== undefined && pendingPax.size !== size) fail("PAX size differs from tar header size");
    const name = pendingPax?.path ?? headerName;
    pendingPax = undefined;
    if (!name.startsWith("package/") || name.includes("\\") || name.split("/").includes("..")) {
      fail("unsafe member path " + JSON.stringify(name));
    }
    entries.push({ name, data: Buffer.from(bytes.subarray(dataStart, dataEnd)) });
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
  if (!sawTerminator) fail("tar terminator is missing");
  if (pendingPax !== undefined) fail("PAX path has no following file");
  if (!entries.length) fail("archive contains no files");
  entries.sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index - 1].name === entries[index].name) fail("duplicate member " + entries[index].name);
  }
  return entries;
}

function writeText(header, start, length, text, label) {
  const value = Buffer.from(text, "utf8");
  if (value.length > length) fail(label + " is too long");
  value.copy(header, start);
}

function writeOctal(header, start, length, value, label) {
  const text = value.toString(8).padStart(length - 1, "0");
  if (text.length !== length - 1) fail(label + " is too large");
  writeText(header, start, length - 1, text, label);
  header[start + length - 1] = 0;
}

function splitUstarPath(path) {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: "" };
  let slash = path.lastIndexOf("/");
  while (slash > 0) {
    const prefix = path.slice(0, slash);
    const name = path.slice(slash + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
    slash = path.lastIndexOf("/", slash - 1);
  }
  return undefined;
}

function tarHeader(path, size, mode, type = 48) {
  const split = splitUstarPath(path);
  if (!split) fail("member path is too long for USTAR " + JSON.stringify(path));
  const header = Buffer.alloc(BLOCK);
  writeText(header, 0, 100, split.name, "member name");
  writeText(header, 345, 155, split.prefix, "member prefix");
  writeOctal(header, 100, 8, mode, "mode");
  writeOctal(header, 108, 8, 0, "uid");
  writeOctal(header, 116, 8, 0, "gid");
  writeOctal(header, 124, 12, size, "member size");
  writeOctal(header, 136, 12, FIXED_MTIME, "mtime");
  header.fill(32, 148, 156);
  header[156] = type;
  writeText(header, 257, 6, "ustar\0", "tar magic");
  writeText(header, 263, 2, "00", "tar version");
  writeOctal(header, 329, 8, 0, "device major");
  writeOctal(header, 337, 8, 0, "device minor");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, "0");
  if (checksumText.length !== 6) fail("tar checksum is too large");
  writeText(header, 148, 6, checksumText, "tar checksum");
  header[154] = 0;
  header[155] = 32;
  return header;
}

function paxPath(path) {
  const payload = " path=" + path + "\n";
  let length = Buffer.byteLength(payload) + 1;
  while (true) {
    const next = Buffer.byteLength(payload) + String(length).length;
    if (next === length) return Buffer.from(String(length) + payload, "utf8");
    length = next;
  }
}

function buildTar(entries) {
  const chunks = [];
  for (const [index, entry] of entries.entries()) {
    const mode = entry.name.startsWith("package/bin/") ? 0o755 : 0o644;
    let headerPath = entry.name;
    if (!splitUstarPath(entry.name)) {
      const pax = paxPath(entry.name);
      const marker = "package/.lockstep-pax/" + String(index).padStart(8, "0");
      chunks.push(tarHeader(marker + ".pax", pax.length, 0o644, 120), pax);
      const paxPadding = (BLOCK - (pax.length % BLOCK)) % BLOCK;
      if (paxPadding) chunks.push(Buffer.alloc(paxPadding));
      headerPath = marker + ".file";
    }
    chunks.push(tarHeader(headerPath, entry.data.length, mode), entry.data);
    const padding = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(chunks);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function gzipStored(bytes) {
  const chunks = [Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff])];
  for (let offset = 0; offset < bytes.length || (offset === 0 && bytes.length === 0); offset += 65535) {
    const length = Math.min(65535, bytes.length - offset);
    const block = Buffer.alloc(5);
    block[0] = offset + length >= bytes.length ? 1 : 0;
    block.writeUInt16LE(length, 1);
    block.writeUInt16LE((~length) & 0xffff, 3);
    chunks.push(block, bytes.subarray(offset, offset + length));
    if (bytes.length === 0) break;
  }
  const footer = Buffer.alloc(8);
  footer.writeUInt32LE(crc32(bytes), 0);
  footer.writeUInt32LE(bytes.length >>> 0, 4);
  chunks.push(footer);
  return Buffer.concat(chunks);
}

const archive = process.argv[2];
if (!archive || process.argv.length !== 3) fail("usage: node ci/canonicalize-npm.mjs <archive.tgz>");
const entries = parseTar(gunzipSync(readFileSync(archive)));
writeFileSync(archive, gzipStored(buildTar(entries)));
`;

/** Return the dependency-free canonical npm archive tool embedded in every kit. */
export function renderCanonicalNpmScript(): string {
  return SCRIPT.endsWith("\n") ? SCRIPT : `${SCRIPT}\n`;
}
