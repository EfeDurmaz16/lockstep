/**
 * tar.gz and zip readers that write only regular files and directories, only inside the target.
 *
 * The caps are enforced while bytes are produced, not after: a tar is read twice (a first pass reads
 * headers and checks counts, declared sizes and paths, a second pass writes), so an archive that is
 * refused writes nothing; a zip's central directory is checked whole before the first entry is
 * inflated, and each entry is inflated with a hard cap at its declared size, so an entry that
 * declares 1 KiB and inflates to 1 GiB stops after 1 KiB. Paths with "..", absolute paths, symlinks,
 * hardlinks and devices are skipped and listed, never followed.
 */
import { closeSync, constants, createReadStream, fstatSync, mkdirSync, openSync, readSync, writeSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";
import { createGunzip, createInflateRaw } from "node:zlib";

/** zlib.crc32 is in Node 22.2 and later; on an older 22 the size check still runs and the CRC check is skipped. */
const zipCrc = (zlib as { crc32?: (data: Uint8Array, value?: number) => number }).crc32;

export interface ArchiveLimits {
  maxBytes: number;
  maxFiles: number;
  maxFileBytes: number;
  maxPathLength: number;
}

export type ArchiveRefusedCode = "too-large" | "too-many" | "path" | "format";

export class ArchiveRefused extends Error {
  readonly code: ArchiveRefusedCode;
  constructor(code: ArchiveRefusedCode, message: string) {
    super(message.startsWith("refused:") ? message : `refused: ${message}`);
    this.name = "ArchiveRefused";
    this.code = code;
  }
}

/** "unsupported" is an entry type this reader does not write (a GNU sparse file, a contiguous-file extension). */
export type SkipReason = "symlink" | "hardlink" | "device" | "outside" | "unsupported";

export interface UnpackResult {
  files: number;
  bytes: number;
  skipped: Array<{ path: string; why: SkipReason }>;
}

/** pax and GNU long-name records are read into memory; nothing legitimate is near this. */
const META_CAP = 1024 * 1024;

type Placed = { target: string } | { why: "outside" } | { root: true };

/** Where an entry lands inside `into`, or why it does not. Throws for a path over the limit. */
function placeEntry(into: string, raw: string, limits: ArchiveLimits): Placed {
  if (raw.length > limits.maxPathLength) throw new ArchiveRefused("path", `an entry path is ${raw.length} characters, over the ${limits.maxPathLength} limit`);
  if (raw.includes("\0")) throw new ArchiveRefused("format", "an entry path holds a NUL byte");
  const path = raw.replace(/\\/g, "/");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return { why: "outside" };
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) return { why: "outside" };
  if (!segments.length) return { root: true };
  const base = resolve(into);
  const target = resolve(base, ...segments);
  if (!target.startsWith(base + sep)) return { why: "outside" };
  return { target };
}

/** Writes regular files and directories under `into`, never through a symlink at the last component. */
class EntryWriter {
  readonly result: UnpackResult = { files: 0, bytes: 0, skipped: [] };
  private fd: number | undefined;

  constructor(readonly into: string) {
    mkdirSync(into, { recursive: true });
  }

  skip(path: string, why: SkipReason): void {
    this.result.skipped.push({ path, why });
  }

  dir(target: string): void {
    mkdirSync(target, { recursive: true });
  }

  open(target: string, mode: number): void {
    mkdirSync(dirname(target), { recursive: true });
    this.fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, mode & 0o111 ? 0o755 : 0o644);
    this.result.files += 1;
  }

  write(chunk: Buffer): void {
    if (this.fd === undefined) return;
    let offset = 0;
    while (offset < chunk.length) offset += writeSync(this.fd, chunk, offset, chunk.length - offset);
    this.result.bytes += chunk.length;
  }

  close(): void {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
  }
}

// ---- tar ----------------------------------------------------------------------------------------

interface TarEntry {
  path: string;
  type: string;
  size: number;
  mode: number;
}

interface TarSink {
  data?(chunk: Buffer): void;
  end?(): void;
}

function cString(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul < 0 ? slice.length : nul).toString("utf8");
}

/** A tar numeric field: octal text, or base-256 when the high bit of the first byte is set. */
function tarNumber(block: Buffer, start: number, length: number): number {
  const field = block.subarray(start, start + length);
  if (field[0]! & 0x80) {
    let value = field[0]! & 0x7f;
    for (let i = 1; i < field.length; i += 1) {
      value = value * 256 + field[i]!;
      if (value > Number.MAX_SAFE_INTEGER) throw new ArchiveRefused("too-large", "a tar entry declares a size past 2^53 bytes");
    }
    return value;
  }
  const text = field.toString("latin1").replace(/[\0 ]+$/g, "").trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new ArchiveRefused("format", "a tar header has a numeric field that is not octal");
  return Number.parseInt(text, 8);
}

function checksumOk(block: Buffer): boolean {
  const stored = tarNumber(block, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 0x20 : block[i]!;
  return sum === stored;
}

/** pax extended header records: "<length> <key>=<value>\n". */
function paxRecords(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) break;
    const length = Number.parseInt(data.subarray(offset, space).toString("latin1"), 10);
    if (!Number.isInteger(length) || length <= 0 || offset + length > data.length) throw new ArchiveRefused("format", "a pax header record is malformed");
    const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return out;
}

/** Streams a .tar.gz once, calling `onEntry` for every file-like entry (pax and GNU long names applied). */
async function walkTarGz(archive: string, limits: ArchiveLimits, onEntry: (entry: TarEntry) => TarSink | undefined): Promise<void> {
  let pending: Buffer = Buffer.alloc(0);
  // Assigned inside closures, so declared through a cast to keep TypeScript from narrowing it to "header".
  let state = "header" as "header" | "data" | "meta" | "pad" | "done";
  let remaining = 0;
  let padding = 0;
  let entries = 0;
  let streamed = 0;
  let zeroBlocks = 0;
  let sink: TarSink | undefined;
  let meta: { type: string; parts: Buffer[]; size: number } | undefined;
  let pax: Record<string, string> = {};
  let longName: string | undefined;

  const header = (block: Buffer): void => {
    if (block.every((byte) => byte === 0)) {
      zeroBlocks += 1;
      if (zeroBlocks >= 2) state = "done";
      return;
    }
    zeroBlocks = 0;
    if (!checksumOk(block)) throw new ArchiveRefused("format", "a tar header checksum does not match");
    const type = String.fromCharCode(block[156]!);
    let size = tarNumber(block, 124, 12);
    if (type === "x" || type === "g" || type === "L" || type === "K") {
      if (size > META_CAP) throw new ArchiveRefused("format", `a tar ${type} header is ${size} bytes`);
      meta = { type, parts: [], size };
      remaining = size;
      padding = (512 - (size % 512)) % 512;
      state = size ? "meta" : "pad";
      if (!size) finishMeta();
      return;
    }
    entries += 1;
    if (entries > limits.maxFiles) throw new ArchiveRefused("too-many", `the archive has more than ${limits.maxFiles} entries`);
    const name = cString(block, 0, 100);
    const ustar = block.subarray(257, 262).toString("latin1") === "ustar";
    const prefix = ustar ? cString(block, 345, 155) : "";
    const path = pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    if (pax.size !== undefined) {
      if (!/^\d+$/.test(pax.size)) throw new ArchiveRefused("format", "a pax size is not a number");
      size = Number(pax.size);
    }
    pax = {};
    longName = undefined;
    const mode = tarNumber(block, 100, 8);
    // Links, devices, fifos and directories carry no data blocks.
    const dataBytes = "123456".includes(type) ? 0 : size;
    // Every data byte is bounded, written or skipped, so a skipped entry cannot make the reader inflate without end.
    streamed += dataBytes;
    if (streamed > limits.maxBytes) throw new ArchiveRefused("too-large", `the archive holds more than ${limits.maxBytes} bytes of entry data`);
    sink = onEntry({ path, type: type === "\0" ? "0" : type, size: dataBytes, mode });
    remaining = dataBytes;
    padding = (512 - (dataBytes % 512)) % 512;
    state = dataBytes ? "data" : "pad";
    if (!dataBytes) sink?.end?.();
  };

  const finishMeta = (): void => {
    const data = Buffer.concat(meta!.parts);
    if (meta!.type === "x") pax = { ...pax, ...paxRecords(data) };
    if (meta!.type === "L") longName = cString(data, 0, data.length);
    meta = undefined;
  };

  const consume = (chunk: Buffer): void => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length && state !== "done") {
      if (state === "header") {
        if (pending.length < 512) return;
        const block = pending.subarray(0, 512);
        pending = pending.subarray(512);
        header(block);
      } else if (state === "data" || state === "meta") {
        const take = Math.min(remaining, pending.length);
        const part = pending.subarray(0, take);
        pending = pending.subarray(take);
        remaining -= take;
        if (state === "data") sink?.data?.(part);
        else meta!.parts.push(Buffer.from(part));
        if (remaining === 0) {
          if (state === "data") sink?.end?.();
          else finishMeta();
          state = "pad";
        }
      } else if (state === "pad") {
        const take = Math.min(padding, pending.length);
        pending = pending.subarray(take);
        padding -= take;
        if (padding === 0) state = "header";
      }
    }
  };

  const tarSink = keepRefusal(async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) {
      consume(chunk);
      if (state === "done") return;
    }
  });
  try {
    await pipeline(createReadStream(archive), createGunzip(), tarSink.run);
  } catch (error) {
    if (tarSink.refused) throw tarSink.refused;
    if (error instanceof ArchiveRefused) throw error;
    // Returning at the end-of-archive marker aborts the rest of the stream; that is the normal end.
    if (state === "done") return;
    throw new ArchiveRefused("format", `the archive is not a readable .tar.gz (${error instanceof Error ? error.message : String(error)})`);
  }
  if (state === "pad" && padding === 0) state = "header";
  if (state !== "done" && !(state === "header" && pending.length === 0)) throw new ArchiveRefused("format", "the archive ends in the middle of an entry");
}

const TAR_SKIP: Record<string, SkipReason> = { "1": "hardlink", "2": "symlink", "3": "device", "4": "device", "6": "device" };

/** Streaming gunzip plus a ustar and pax reader. Regular files and directories only. */
export async function untarGz(archive: string, into: string, limits: ArchiveLimits): Promise<UnpackResult> {
  // Pass 1: headers only. Counts, declared sizes and path lengths are checked before anything is written.
  let declared = 0;
  await walkTarGz(archive, limits, (entry) => {
    const placed = placeEntry(into, entry.path, limits);
    const regular = entry.type === "0" || entry.type === "7";
    if (!regular || !("target" in placed)) return undefined;
    if (entry.size > limits.maxFileBytes) throw new ArchiveRefused("too-large", `${entry.path} declares ${entry.size} bytes, over the ${limits.maxFileBytes} byte limit for one file`);
    declared += entry.size;
    if (declared > limits.maxBytes) throw new ArchiveRefused("too-large", `the archive declares more than ${limits.maxBytes} bytes`);
    return undefined;
  });
  // Pass 2: write.
  const writer = new EntryWriter(into);
  try {
    await walkTarGz(archive, limits, (entry) => {
      const placed = placeEntry(into, entry.path, limits);
      if ("root" in placed) return undefined;
      if ("why" in placed) {
        writer.skip(entry.path, placed.why);
        return undefined;
      }
      const skipped = TAR_SKIP[entry.type];
      if (skipped) {
        writer.skip(entry.path, skipped);
        return undefined;
      }
      if (entry.type === "5") {
        writer.dir(placed.target);
        return undefined;
      }
      if (entry.type !== "0" && entry.type !== "7") {
        writer.skip(entry.path, "unsupported");
        return undefined;
      }
      writer.open(placed.target, entry.mode);
      let written = 0;
      return {
        data(chunk) {
          written += chunk.length;
          if (writer.result.bytes + chunk.length > limits.maxBytes || written > limits.maxFileBytes) throw new ArchiveRefused("too-large", "the archive grew past its declared size");
          writer.write(chunk);
        },
        end: () => writer.close(),
      };
    });
  } finally {
    writer.close();
  }
  return writer.result;
}

// ---- zip ----------------------------------------------------------------------------------------

interface ZipEntry {
  path: string;
  method: number;
  flags: number;
  crc: number;
  compressed: number;
  size: number;
  local: number;
  unixType: number | undefined;
  mode: number;
}

const ZIP_TYPE_SKIP: Record<number, SkipReason> = { 0o120000: "symlink", 0o020000: "device", 0o060000: "device", 0o010000: "device", 0o140000: "device" };
/** A central directory larger than this is not something this reader takes. */
const CENTRAL_CAP = 64 * 1024 * 1024;

function readAt(fd: number, position: number, length: number): Buffer {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const got = readSync(fd, out, done, length - done, position + done);
    if (got === 0) throw new ArchiveRefused("format", "the zip ends early");
    done += got;
  }
  return out;
}

function centralDirectory(fd: number, fileSize: number, limits: ArchiveLimits): ZipEntry[] {
  const tailSize = Math.min(fileSize, 22 + 65535);
  const tail = readAt(fd, fileSize - tailSize, tailSize);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ArchiveRefused("format", "no zip end-of-central-directory record");
  const count = tail.readUInt16LE(eocd + 10);
  const size = tail.readUInt32LE(eocd + 12);
  const offset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new ArchiveRefused("format", "zip64 archives are not read");
  if (count > limits.maxFiles) throw new ArchiveRefused("too-many", `the zip has ${count} entries, over the ${limits.maxFiles} limit`);
  if (size > CENTRAL_CAP || offset + size > fileSize) throw new ArchiveRefused("format", "the zip central directory is out of bounds");
  const cd = readAt(fd, offset, size);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ArchiveRefused("format", "a zip central directory record is malformed");
    const madeBy = cd.readUInt16LE(p + 4) >> 8;
    const nameLength = cd.readUInt16LE(p + 28);
    const extraLength = cd.readUInt16LE(p + 30);
    const commentLength = cd.readUInt16LE(p + 32);
    const external = cd.readUInt32LE(p + 38);
    const entry: ZipEntry = {
      flags: cd.readUInt16LE(p + 8),
      method: cd.readUInt16LE(p + 10),
      crc: cd.readUInt32LE(p + 16),
      compressed: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      local: cd.readUInt32LE(p + 42),
      path: cd.subarray(p + 46, p + 46 + nameLength).toString("utf8"),
      unixType: madeBy === 3 ? (external >>> 16) & 0o170000 : undefined,
      mode: madeBy === 3 ? (external >>> 16) & 0o777 : 0o644,
    };
    if (entry.compressed === 0xffffffff || entry.size === 0xffffffff || entry.local === 0xffffffff) throw new ArchiveRefused("format", "zip64 entries are not read");
    entries.push(entry);
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Central-directory reader; each entry inflated with a hard output cap. Stored and deflate only. */
export async function unzip(archive: string, into: string, limits: ArchiveLimits): Promise<UnpackResult> {
  const fd = openSync(archive, "r");
  try {
    const fileSize = fstatSync(fd).size;
    const entries = centralDirectory(fd, fileSize, limits);
    // Check everything before the first byte is written.
    let declared = 0;
    const plan = entries.map((entry) => {
      const placed = placeEntry(into, entry.path, limits);
      const isDir = entry.path.endsWith("/") || entry.unixType === 0o040000;
      const skip = entry.unixType !== undefined ? ZIP_TYPE_SKIP[entry.unixType] : undefined;
      if (!isDir && !skip && "target" in placed) {
        if (entry.flags & 1) throw new ArchiveRefused("format", `${entry.path} is encrypted`);
        if (entry.method !== 0 && entry.method !== 8) throw new ArchiveRefused("format", `${entry.path} uses compression method ${entry.method}; only stored and deflate are read`);
        if (entry.size > limits.maxFileBytes) throw new ArchiveRefused("too-large", `${entry.path} declares ${entry.size} bytes, over the ${limits.maxFileBytes} byte limit for one file`);
        declared += entry.size;
        if (declared > limits.maxBytes) throw new ArchiveRefused("too-large", `the zip declares more than ${limits.maxBytes} bytes`);
      }
      return { entry, placed, isDir, skip };
    });
    const writer = new EntryWriter(into);
    try {
      for (const { entry, placed, isDir, skip } of plan) {
        if ("root" in placed) continue;
        if ("why" in placed) {
          writer.skip(entry.path, placed.why);
          continue;
        }
        if (skip) {
          writer.skip(entry.path, skip);
          continue;
        }
        if (isDir) {
          writer.dir(placed.target);
          continue;
        }
        const head = readAt(fd, entry.local, 30);
        if (head.readUInt32LE(0) !== 0x04034b50) throw new ArchiveRefused("format", `${entry.path} has no local header`);
        const start = entry.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        if (start + entry.compressed > fileSize) throw new ArchiveRefused("format", `${entry.path} runs past the end of the zip`);
        if (entry.method === 0 && entry.compressed !== entry.size) throw new ArchiveRefused("format", `${entry.path} is stored with two different sizes`);
        writer.open(placed.target, entry.mode);
        let produced = 0;
        let crc = 0;
        const drainEntry = async (source: AsyncIterable<Buffer>): Promise<void> => {
          for await (const chunk of source) {
            produced += chunk.length;
            if (produced > entry.size) throw new ArchiveRefused("too-large", `${entry.path} declares ${entry.size} bytes and inflates to more`);
            if (zipCrc) crc = zipCrc(chunk, crc);
            writer.write(chunk);
          }
        };
        const raw = entry.compressed ? createReadStream(archive, { start, end: start + entry.compressed - 1 }) : undefined;
        const zipSink = keepRefusal(drainEntry);
        try {
          if (raw && entry.method === 8) await pipeline(raw, createInflateRaw(), zipSink.run);
          else if (raw) await pipeline(raw, zipSink.run);
        } catch (error) {
          if (zipSink.refused) throw zipSink.refused;
          if (error instanceof ArchiveRefused) throw error;
          throw new ArchiveRefused("format", `${entry.path} does not inflate (${error instanceof Error ? error.message : String(error)})`);
        } finally {
          writer.close();
        }
        if (produced !== entry.size) throw new ArchiveRefused("format", `${entry.path} declares ${entry.size} bytes and holds ${produced}`);
        if (zipCrc && (crc >>> 0) !== entry.crc) throw new ArchiveRefused("format", `${entry.path} fails its CRC check`);
      }
    } finally {
      writer.close();
    }
    return writer.result;
  } finally {
    closeSync(fd);
  }
}

/**
 * A pipeline sink that remembers the reader's own refusal. Node 22 rejects pipeline() with an AbortError when the
 * last stage throws, so a cap ("too-large") read as "not a readable .tar.gz"; the caller rethrows the refusal.
 */
function keepRefusal(sink: (source: AsyncIterable<Buffer>) => Promise<void>): { run: (source: AsyncIterable<Buffer>) => Promise<void>; refused?: ArchiveRefused } {
  const holder: { run: (source: AsyncIterable<Buffer>) => Promise<void>; refused?: ArchiveRefused } = {
    run: async (source) => {
      try {
        await sink(source);
      } catch (error) {
        if (error instanceof ArchiveRefused) holder.refused = error;
        throw error;
      }
    },
  };
  return holder;
}
