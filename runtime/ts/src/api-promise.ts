// The promise every call returns (design 4.12): await it for the decoded value, asResponse() for the raw
// Response with no decode, withResponse() for the value, the Response and the request id together. The
// request id travels on the result, never on the client, so concurrent calls cannot see each other's ids.

/** What a finished request hands its promise. */
export interface CallHandle<T> {
  readonly requestId: string | null;
  /** The final response. A buffered body gives a fresh copy on every call. */
  response(): Response;
  /** The decoded value, computed once. */
  parse(): Promise<T>;
}

export interface WithResponse<T> {
  readonly data: T;
  readonly response: Response;
  readonly requestId: string | null;
}

/**
 * JSON with no lost precision: an integer outside the safe range is returned as its decimal string
 * (design cut C4). Needs JSON.parse source access; where the engine lacks it the parsed number is kept.
 */
export function parseJson(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && !Number.isSafeInteger(value) && typeof context?.source === "string" && /^-?\d+$/.test(context.source)) return context.source;
    return value;
  });
}

export class APIPromise<T> extends Promise<T> {
  private readonly start: () => Promise<CallHandle<T>>;
  private readonly settle: { resolve: (value: T) => void; reject: (reason: unknown) => void };
  private pending: Promise<CallHandle<T>> | undefined;
  private begun = false;

  /** Lazy promises send nothing until awaited (list calls); others start at once. */
  constructor(start: () => Promise<CallHandle<T>>, lazy = false) {
    let settle!: { resolve: (value: T) => void; reject: (reason: unknown) => void };
    super((resolve, reject) => {
      settle = { resolve, reject };
    });
    this.settle = settle;
    this.start = start;
    if (!lazy) this.begin();
  }

  /** The request, sent once whatever asks for it. */
  protected handle(): Promise<CallHandle<T>> {
    return (this.pending ??= this.start());
  }

  private begin(): void {
    if (this.begun) return;
    this.begun = true;
    this.handle().then((handle) => handle.parse()).then(this.settle.resolve, this.settle.reject);
  }

  override then<A = T, B = never>(onfulfilled?: ((value: T) => A | PromiseLike<A>) | null, onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    this.begin();
    return super.then(onfulfilled, onrejected);
  }

  /** The raw Response, its body unread. Errors still throw; retries still happen. */
  asResponse(): Promise<Response> {
    void super.then(undefined, () => undefined);
    return this.handle().then((handle) => handle.response());
  }

  withResponse(): Promise<WithResponse<T>> {
    this.begin();
    void super.then(undefined, () => undefined);
    return this.handle().then(async (handle) => ({ data: await handle.parse(), response: handle.response(), requestId: handle.requestId }));
  }
}

Object.defineProperty(APIPromise, Symbol.species, { configurable: true, value: Promise });
