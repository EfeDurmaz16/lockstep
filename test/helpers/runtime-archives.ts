/**
 * Builders for hostile tar.gz and zip archives, made inside the test that uses them so no large or
 * hostile binary is committed. Shared by the runtime archive and workspace tests.
 */
import { createWriteStream, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { createDeflateRaw, createGzip, deflateRawSync, gzipSync } from "node:zlib";
import * as zlib from "node:zlib";

export interface TarItem {
  name: string;
  /** "0" file, "1" hardlink, "2" symlink, "5" directory, "S" GNU sparse, ... */
  type?: string;
  data?: Buffer;
  /** Written into the header instead of data.length (a declared size with no data behind it). */
  declaredSize?: number;
  linkname?: string;
  mode?: number;
}

/** One 512-byte ustar header with a valid checksum. */
export function tarHeader(item: TarItem): Buffer {
  const block = Buffer.alloc(512);
  const size = item.declaredSize ?? item.data?.length ?? 0;
  block.write(item.name, 0, 100, "utf8");
  block.write(`${(item.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, 8, "latin1");
  block.write("0000000\0", 108, 8, "latin1");
  block.write("0000000\0", 116, 8, "latin1");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "latin1");
  block.write("00000000000\0", 136, 12, "latin1");
  block.fill(0x20, 148, 156);
  block.write(item.type ?? "0", 156, 1, "latin1");
  if (item.linkname) block.write(item.linkname, 157, 100, "utf8");
  block.write("ustar\0", 257, 6, "latin1");
  block.write("00", 263, 2, "latin1");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "latin1");
  return block;
}

/** A whole tar (entries plus the two zero blocks), not compressed. */
export function tarBytes(items: TarItem[], options: { end?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  for (const item of items) {
    parts.push(tarHeader(item));
    if (item.data?.length) {
      parts.push(item.data);
      const pad = (512 - (item.data.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  if (options.end !== false) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export function tarGz(items: TarItem[], options: { end?: boolean } = {}): Buffer {
  return gzipSync(tarBytes(items, options));
}

/** Streams `count` empty files into a .tar.gz at `path` without holding the tar in memory. */
export async function writeManyEmptyEntries(path: string, count: number): Promise<void> {
  const gzip = createGzip({ level: 1 });
  const out = createWriteStream(path);
  gzip.pipe(out);
  const batch: Buffer[] = [];
  for (let i = 0; i < count; i += 1) {
    batch.push(tarHeader({ name: `e/${i}` }));
    if (batch.length === 2048 || i === count - 1) {
      if (!gzip.write(Buffer.concat(batch.splice(0)))) await once(gzip, "drain");
    }
  }
  gzip.end(Buffer.alloc(1024));
  await once(out, "close");
}

export interface ZipItem {
  name: string;
  data?: Buffer;
  /** 0 stored, 8 deflate. Default 8. */
  method?: number;
  /** The raw compressed bytes to store instead of compressing `data`. */
  compressed?: Buffer;
  /** Written as the uncompressed size instead of data.length. */
  declaredSize?: number;
  crc?: number;
  /** Unix mode bits for the external attributes, e.g. 0o120777 for a symlink. */
  unixMode?: number;
}

const crcOf = (data: Buffer): number => (zlib as unknown as { crc32: (data: Buffer) => number }).crc32(data);

export function zipBytes(items: ZipItem[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const data = item.data ?? Buffer.alloc(0);
    const method = item.method ?? 8;
    const body = item.compressed ?? (method === 8 ? deflateRawSync(data) : data);
    const name = Buffer.from(item.name, "utf8");
    const crc = item.crc ?? crcOf(data);
    const size = item.declaredSize ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((item.unixMode ?? (item.name.endsWith("/") ? 0o040755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** A raw deflate stream of `bytes` zeros, built in 1 MiB steps (1 GiB of zeros is about 1 MiB of deflate). */
export async function deflatedZeros(bytes: number): Promise<Buffer> {
  const deflate = createDeflateRaw({ level: 9 });
  const parts: Buffer[] = [];
  deflate.on("data", (chunk: Buffer) => parts.push(chunk));
  const done = once(deflate, "end");
  const step = Buffer.alloc(1024 * 1024);
  for (let left = bytes; left > 0; left -= step.length) {
    if (!deflate.write(left >= step.length ? step : step.subarray(0, left))) await once(deflate, "drain");
  }
  deflate.end();
  await done;
  return Buffer.concat(parts);
}

/** Every path under `dir`, relative, sorted, with a trailing "/" on directories. */
export function listTree(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const rel = `${prefix}${name}`;
    const stat = lstatSync(join(dir, name));
    if (stat.isDirectory()) out.push(`${rel}/`, ...listTree(join(dir, name), `${rel}/`));
    else out.push(rel);
  }
  return out;
}
