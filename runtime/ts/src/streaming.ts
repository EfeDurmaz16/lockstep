import type { StreamDialect } from "./descriptor.ts";
import { ApiConnectionError, RequestAbortedError, StreamError, TimeoutError, transportError, valueAt } from "./errors.ts";
import { parseJson } from "./api-promise.ts";

// Server-sent events (design 5.5): an incremental parser, the kit's stream dialect (sentinel, dropped events,
// the error event), one reconnect with Last-Event-ID for a safe operation whose connection drops after an event
// with an id, and the Stream a streaming call returns (iterate once, tee, close, toReadableStream).

export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
}

/** Incremental SSE parsing: push text as it arrives, take the events it completes. An event cut off at the end is dropped. */
export class SseDecoder {
  private pending = "";
  private data: string[] = [];
  private event = "";
  private id: string | undefined;
  private seen = false;
  push(text: string): SseEvent[] {
    this.pending += text;
    const out: SseEvent[] = [];
    for (let cut = this.pending.search(/\r\n|\r|\n/); cut >= 0; cut = this.pending.search(/\r\n|\r|\n/)) {
      const line = this.pending.slice(0, cut);
      const width = this.pending.startsWith("\r\n", cut) ? 2 : 1;
      if (this.pending[cut] === "\r" && width === 1 && cut === this.pending.length - 1) break;
      this.pending = this.pending.slice(cut + width);
      const event = this.line(line);
      if (event) out.push(event);
    }
    return out;
  }
  private line(line: string): SseEvent | undefined {
    if (line === "") {
      if (!this.seen) return undefined;
      const event: SseEvent = { event: this.event || "message", data: this.data.join("\n"), ...(this.id !== undefined ? { id: this.id } : {}) };
      this.data = [];
      this.event = "";
      this.id = undefined;
      this.seen = false;
      return event;
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") {
      this.data.push(value);
      this.seen = true;
    } else if (field === "event") {
      this.event = value;
      this.seen = true;
    } else if (field === "id" && !value.includes("\0")) {
      this.id = value;
      this.seen = true;
    }
    return undefined;
  }
}

export interface StreamInit {
  readonly response: Response;
  readonly requestId: string | null;
  readonly dialect: StreamDialect;
  /** Aborts the underlying request: close() and an early break use it. */
  readonly abort: () => void;
  readonly signal?: AbortSignal | undefined;
  /** Milliseconds one read may wait. */
  readonly idleTimeoutMs: number;
  /** Opens the stream again from an event id; absent when the operation is not safe to repeat. */
  readonly reconnect?: ((lastEventId: string) => Promise<Response>) | undefined;
  readonly secrets?: readonly string[];
}

function parseData(data: string): unknown {
  try {
    return parseJson(data);
  } catch {
    return data;
  }
}

async function readWithin<T>(read: Promise<T>, ms: number, signal: AbortSignal | undefined): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new TimeoutError({ message: `no stream data for ${ms} ms`, retryable: true })), ms);
        onAbort = () => reject(new RequestAbortedError({ message: "the stream was aborted", cause: signal?.reason }));
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

export interface Stream<Event> extends AsyncIterable<Event> {}

/** A live event stream owned by one call. Iterate it once; leaving the loop early or close() aborts the request. */
export class Stream<Event> {
  readonly response: Response;
  readonly requestId: string | null;
  private readonly init: StreamInit;
  private consumed = false;
  private closed = false;
  constructor(init: StreamInit) {
    this.init = init;
    this.response = init.response;
    this.requestId = init.requestId;
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => this.iterate() });
  }

  private iterate(): AsyncGenerator<Event> {
    if (this.consumed) throw new StreamError({ message: "a stream can be iterated once; use tee() for two readers" });
    this.consumed = true;
    return this.events();
  }

  private async *events(): AsyncGenerator<Event> {
    const { dialect, signal, idleTimeoutMs } = this.init;
    let response = this.init.response;
    let lastId: string | undefined;
    let reconnected = false;
    for (;;) {
      const body = response.body;
      if (!body) return;
      const reader = body.getReader();
      const text = new TextDecoder();
      const decoder = new SseDecoder();
      let finished = false;
      try {
        for (;;) {
          const read = await readWithin(reader.read(), idleTimeoutMs, signal);
          if (read.done) {
            finished = true;
            return;
          }
          for (const event of decoder.push(text.decode(read.value, { stream: true }))) {
            if (event.id !== undefined) lastId = event.id;
            if (dialect.skipEvents.includes(event.event)) continue;
            if (dialect.sentinel !== undefined && event.data === dialect.sentinel) {
              finished = true;
              return;
            }
            const value = parseData(event.data);
            const code = dialect.errorCodePath ? valueAt(value, dialect.errorCodePath) : undefined;
            if ((dialect.errorEvent !== undefined && event.event === dialect.errorEvent) || (code !== undefined && code !== null)) {
              const message = dialect.errorMessagePath ? valueAt(value, dialect.errorMessagePath) : undefined;
              const codeText = typeof code === "string" ? code : undefined;
              throw new StreamError({ message: [codeText, typeof message === "string" ? message : event.data].filter(Boolean).join(": "), code: codeText, requestId: this.requestId, body: value });
            }
            yield value as Event;
          }
        }
      } catch (error) {
        if (this.closed) return;
        if (error instanceof StreamError || error instanceof RequestAbortedError || error instanceof TimeoutError) throw error;
        if (signal?.aborted) throw new RequestAbortedError({ message: "the stream was aborted", cause: signal.reason });
        if (this.init.reconnect && lastId !== undefined && !reconnected) {
          reconnected = true;
          void reader.cancel().catch(() => undefined);
          response = await this.init.reconnect(lastId);
          continue;
        }
        throw transportError(ApiConnectionError, "the stream connection dropped", error, this.init.secrets ?? []);
      } finally {
        if (!finished) void reader.cancel().catch(() => undefined);
        else reader.releaseLock();
      }
    }
  }

  /** Two readers of the same events: each gets every event, in order. */
  tee(): [Stream<Event>, Stream<Event>] {
    const source = this.iterate();
    const queues: Array<Array<IteratorResult<Event> | { error: unknown }>> = [[], []];
    const waiting: Array<(() => void) | undefined> = [undefined, undefined];
    let pulling: Promise<void> | undefined;
    const pull = (): Promise<void> => (pulling ??= source.next().then(
      (result) => { for (const queue of queues) queue.push(result); },
      (error: unknown) => { for (const queue of queues) queue.push({ error }); },
    ).finally(() => { pulling = undefined; waiting.forEach((wake) => wake?.()); }));
    const side = (index: 0 | 1): Stream<Event> => {
      async function* read(): AsyncGenerator<Event> {
        for (;;) {
          const queue = queues[index]!;
          if (!queue.length) await pull();
          const next = queue.shift();
          if (!next) continue;
          if ("error" in next) throw next.error;
          if (next.done) return;
          yield next.value;
        }
      }
      const copy = Object.create(Stream.prototype) as Stream<Event>;
      Object.assign(copy, { response: this.response, requestId: this.requestId, init: this.init, consumed: false, closed: false });
      Object.defineProperty(copy, Symbol.asyncIterator, { value: () => read() });
      return copy;
    };
    return [side(0), side(1)];
  }

  /** Stop reading and abort the request. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.init.abort();
    await this.init.response.body?.cancel().catch(() => undefined);
  }

  /** The events as newline-separated JSON bytes, for handing a stream across a boundary (a Response body). */
  toReadableStream(): ReadableStream<Uint8Array> {
    const iterator = this[Symbol.asyncIterator]();
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(JSON.stringify(next.value) + "\n"));
      },
      async cancel() {
        await iterator.return?.(undefined);
      },
    });
  }
}
