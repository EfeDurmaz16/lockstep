import { ValidationError } from "./errors.ts";

// Request bodies that are not JSON (design 5.5): form-urlencoded pairs, and multipart built by hand so a file
// part can be a stream that is never buffered. A file part takes a File or Blob, bytes, an ArrayBuffer, a fetch
// Response, a ReadableStream, an async iterable of bytes (a Node ReadStream), or the value toFile or
// fileFromStream returns. A plain object where a file belongs is refused, never sent as fields.

export type BodyValue = string | Blob | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> | URLSearchParams;

export interface EncodedBody {
  readonly body: BodyValue;
  readonly contentType: string;
  /** False when the body is a one-shot stream: such a request is never retried. */
  readonly replayable: boolean;
}

const STREAM_BRAND = Symbol.for("lockstep.runtime.file-stream");

/** A file part read from a stream as it is sent. */
export interface FileStream {
  readonly [STREAM_BRAND]: true;
  readonly stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;
  readonly name: string;
  readonly type: string;
}

export type Uploadable = Blob | Uint8Array | ArrayBuffer | ArrayBufferView | Response | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | FileStream;

/** A file part from a stream, with a name and a type, not buffered. */
export function fileFromStream(stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>, name: string, options: { type?: string } = {}): FileStream {
  return { [STREAM_BRAND]: true, stream, name, type: options.type ?? "application/octet-stream" };
}

function isFileStream(value: unknown): value is FileStream {
  return value !== null && typeof value === "object" && (value as Record<symbol, unknown>)[STREAM_BRAND] === true;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array> {
  return value !== null && typeof value === "object" && typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === "function";
}

/** Whether a value is something a file part can carry. */
export function isUploadable(value: unknown): value is Uploadable {
  if (value === null || typeof value !== "object") return false;
  return (typeof Blob !== "undefined" && value instanceof Blob) || value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    || (typeof Response !== "undefined" && value instanceof Response) || (typeof ReadableStream !== "undefined" && value instanceof ReadableStream)
    || isAsyncIterable(value) || isFileStream(value);
}

async function bytesOfIterable(source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  const iterator = iteratorOf(source);
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) chunks.push(next.value);
  return concatBytes(chunks);
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** A File from any uploadable value. This reads the whole value; use fileFromStream to send a stream unbuffered. */
export async function toFile(value: Uploadable, name?: string, options: { type?: string } = {}): Promise<File> {
  if (typeof File !== "undefined" && value instanceof File && name === undefined && options.type === undefined) return value;
  let bytes: BlobPart;
  let type = options.type;
  if (value instanceof Blob) {
    bytes = value;
    type ??= value.type;
    name ??= (value as Blob & { name?: string }).name;
  } else if (value instanceof Response) bytes = await value.arrayBuffer();
  else if (value instanceof ArrayBuffer) bytes = value;
  else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  else if (isFileStream(value)) {
    bytes = await bytesOfIterable(value.stream);
    name ??= value.name;
    type ??= value.type;
  } else bytes = await bytesOfIterable(value as AsyncIterable<Uint8Array>);
  return new File([bytes], name ?? "blob", type ? { type } : {});
}

/** application/x-www-form-urlencoded pairs: arrays repeat the key, objects nest as key[sub]. */
export function formBodyPairs(body: object): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(prefix, item);
      return;
    }
    if (typeof value === "object" && !(value instanceof Date)) {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) walk(`${prefix}[${key}]`, inner);
      return;
    }
    out.push([prefix, value instanceof Date ? value.toISOString() : String(value)]);
  };
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) walk(key, value);
  return out;
}

type PartContent = Uint8Array | Blob | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;
interface Part { readonly head: string; readonly content: PartContent }

function quote(text: string): string {
  return text.replace(/["\r\n\\]/g, (char) => encodeURIComponent(char));
}

const TEXT = new TextEncoder();

function filePart(name: string, value: Uploadable): Part {
  let filename = "blob";
  let type = "application/octet-stream";
  let content: PartContent;
  if (isFileStream(value)) {
    filename = value.name;
    type = value.type;
    content = value.stream;
  } else if (value instanceof Blob) {
    filename = (value as Blob & { name?: string }).name || "blob";
    type = value.type || type;
    content = value;
  } else if (value instanceof Response) {
    filename = new URL(value.url || "http://x/blob").pathname.split("/").pop() || "blob";
    type = value.headers.get("content-type") ?? type;
    if (!value.body) content = new Uint8Array();
    else content = value.body;
  } else if (value instanceof ArrayBuffer) content = new Uint8Array(value);
  else if (ArrayBuffer.isView(value)) content = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  else content = value;
  return { head: `Content-Disposition: form-data; name="${quote(name)}"; filename="${quote(filename)}"\r\nContent-Type: ${type}\r\n\r\n`, content };
}

function collectParts(body: Record<string, unknown>, files: readonly string[]): Part[] {
  const parts: Part[] = [];
  const walk = (name: string, value: unknown, fileField: boolean): void => {
    if (value === undefined || value === null) return;
    if (isUploadable(value)) {
      parts.push(filePart(name, value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(name, item, fileField);
      return;
    }
    if (fileField) throw new ValidationError({ message: `${name} must be a file (File, Blob, Uint8Array, ArrayBuffer, Response, ReadableStream or toFile()), not ${typeof value === "object" ? "a plain object" : typeof value}` });
    if (typeof value === "object" && !(value instanceof Date)) {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) walk(`${name}[${key}]`, inner, false);
      return;
    }
    parts.push({ head: `Content-Disposition: form-data; name="${quote(name)}"\r\n\r\n`, content: TEXT.encode(value instanceof Date ? value.toISOString() : String(value)) });
  };
  for (const [key, value] of Object.entries(body)) walk(key, value, files.includes(key));
  return parts;
}

/** Bytes of a stream one chunk at a time; a ReadableStream through its reader, which every host has. */
export function iteratorOf(source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>): AsyncIterator<Uint8Array> {
  if (typeof ReadableStream !== "undefined" && source instanceof ReadableStream) {
    const reader = source.getReader();
    return {
      next: async () => {
        const read = await reader.read();
        return read.done ? { done: true, value: undefined } : { done: false, value: read.value };
      },
      return: async () => {
        await reader.cancel().catch(() => undefined);
        return { done: true, value: undefined };
      },
    };
  }
  return (source as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
}

function isStreaming(content: PartContent): content is ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> {
  return !(content instanceof Uint8Array) && !(typeof Blob !== "undefined" && content instanceof Blob);
}

/** A multipart/form-data body. All parts in memory: a replayable Blob. Any stream part: a one-shot ReadableStream. */
export function encodeMultipart(body: Record<string, unknown>, files: readonly string[], boundary: string): EncodedBody {
  const parts = collectParts(body, files);
  const contentType = `multipart/form-data; boundary=${boundary}`;
  const pieces: PartContent[] = [];
  for (const part of parts) {
    pieces.push(TEXT.encode(`--${boundary}\r\n${part.head}`), part.content, TEXT.encode("\r\n"));
  }
  pieces.push(TEXT.encode(`--${boundary}--\r\n`));
  if (!pieces.some(isStreaming)) return { body: new Blob(pieces as BlobPart[]), contentType, replayable: true };
  let index = 0;
  let current: AsyncIterator<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (current) {
          const next = await current.next();
          if (!next.done) {
            controller.enqueue(next.value);
            return;
          }
          current = undefined;
        }
        const piece = pieces[index++];
        if (piece === undefined) {
          controller.close();
          return;
        }
        if (piece instanceof Uint8Array) {
          controller.enqueue(piece);
          return;
        }
        if (piece instanceof Blob) {
          controller.enqueue(new Uint8Array(await piece.arrayBuffer()));
          return;
        }
        current = iteratorOf(piece);
      }
    },
    async cancel() {
      await current?.return?.();
    },
  });
  return { body: stream, contentType, replayable: false };
}
