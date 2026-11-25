import { ApiConnectionError, ApiError, RequestAbortedError, ResponseDecodeError, TimeoutError, requestIdFrom } from "./errors.ts";

// Server-sent events: an incremental reader and the stream object a streaming call returns.
// "[DONE]" ends the stream unyielded. Stage R.2 applies the kit's stream dialect (CONSTANTS.streamDialect).

export async function* readSseStream(response: Response, onId: (id: string) => void, onReader?: (reader: ReadableStreamDefaultReader<Uint8Array>) => void): AsyncGenerator<unknown> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  onReader?.(reader);
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  let eventId: string | undefined;
  const parse = (raw: string): unknown => {
    try { return JSON.parse(raw); } catch { return raw; }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) pending += decoder.decode(value, { stream: true });
      if (done) pending += decoder.decode();
      let cut = pending.indexOf("\n");
      while (cut >= 0) {
        const line = pending.slice(0, cut).replace(/\r$/, "");
        pending = pending.slice(cut + 1);
        if (line === "") {
          const raw = data.join("\n");
          data = [];
          if (raw && raw !== "[DONE]") {
            // Committed at dispatch, as EventSource does, so a resume asks for what comes after.
            if (eventId !== undefined) onId(eventId);
            yield parse(raw);
          }
          eventId = undefined;
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        } else if (line.startsWith("id:")) {
          eventId = line.slice(3).trim();
        }
        cut = pending.indexOf("\n");
      }
      if (done) break;
    }
    const tail = data.join("\n");
    if (tail && tail !== "[DONE]") {
      if (eventId !== undefined) onId(eventId);
      yield parse(tail);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export interface SSEStream<T = unknown> extends AsyncIterable<T> {}

/** A live SSE response owned by one call. Breaks and aborts close the body. */
export class SSEStream<T = unknown> {
  readonly response: Response;
  lastEventId?: string;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private readonly iterator: AsyncGenerator<unknown>;
  private readonly signal?: AbortSignal | undefined;
  private readonly timeout: number;
  private readonly onAbort: () => void;
  private closed = false;
  constructor(response: Response, onId: (id: string) => void, signal?: AbortSignal, timeout = 80_000) {
    this.response = response;
    this.signal = signal;
    this.timeout = timeout;
    this.iterator = readSseStream(response, (id) => { this.lastEventId = id; onId(id); }, (reader) => { this.reader = reader; });
    this.onAbort = () => {
      const cancelled = this.reader ? this.reader.cancel() : this.response.body?.cancel();
      if (cancelled) void cancelled.catch(() => {});
    };
    if (signal?.aborted) this.onAbort();
    else signal?.addEventListener("abort", this.onAbort, { once: true });
    // Defined here, and typed by the interface above, so the emitted declaration names the iterator once.
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => this });
  }
  async next(): Promise<IteratorResult<T>> {
    if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason);
    if (this.closed) return { done: true, value: undefined as T };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onReadAbort: (() => void) | undefined;
    try {
      const timed = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new TimeoutError(new Error("stream read timed out"))); }, this.timeout);
      });
      const aborted = new Promise<never>((_resolve, reject) => {
        onReadAbort = () => reject(new RequestAbortedError(this.signal?.reason));
        this.signal?.addEventListener("abort", onReadAbort, { once: true });
      });
      const result = await Promise.race([this.iterator.next(), timed, aborted]) as IteratorResult<T>;
      if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason);
      return result;
    } catch (cause) {
      await this.close();
      if (cause instanceof ApiError) throw cause;
      if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason ?? cause);
      if (cause instanceof SyntaxError) {
        throw new ResponseDecodeError(this.response.status, { error: "invalid SSE event data" }, Object.fromEntries(this.response.headers.entries()), requestIdFrom(this.response.headers), cause);
      }
      throw new ApiConnectionError(cause);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onReadAbort) this.signal?.removeEventListener("abort", onReadAbort);
    }
  }
  async return(): Promise<IteratorResult<T>> {
    await this.close();
    return { done: true, value: undefined as T };
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener("abort", this.onAbort);
    if (this.reader) await this.reader.cancel().catch(() => {});
    else await this.response.body?.cancel().catch(() => {});
    await this.iterator.return(undefined).catch(() => {});
  }
}
