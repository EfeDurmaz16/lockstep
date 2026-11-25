// The promise every call returns: lazy parse on first await, the raw Response through asResponse(),
// and the data with its Response and request id through withResponse().

export interface APIResponse<T> {
  readonly data: T;
  /** Untouched clone of the final response. */
  readonly response: Response;
  readonly requestId?: string | undefined;
}

export interface APIResponseHandle<T> {
  readonly response: Response;
  readonly requestId?: string | undefined;
  readonly ownedStream: boolean;
  readonly prepareRaw: () => Promise<void>;
  readonly data: () => Promise<T>;
}

export class APIPromise<T> extends Promise<T> {
  private readonly handlePromise: Promise<APIResponseHandle<T>>;
  private readonly resultPromise: Promise<APIResponse<T>>;
  private readonly startResult: () => void;
  constructor(handlePromise: Promise<APIResponseHandle<T>>) {
    let startResult = () => {};
    const gate = new Promise<void>((resolve) => { startResult = resolve; });
    const resultPromise = gate.then(() => handlePromise.then(async (handle) => Object.freeze({
      data: await handle.data(),
      response: handle.ownedStream ? handle.response : handle.response.clone(),
      requestId: handle.requestId,
    })));
    super((resolve, reject) => { void resultPromise.then((result) => resolve(result.data), reject); });
    this.handlePromise = handlePromise;
    this.resultPromise = resultPromise;
    this.startResult = startResult;
  }
  private result(): Promise<APIResponse<T>> {
    this.startResult();
    return this.resultPromise;
  }
  then<TResult1 = T, TResult2 = never>(
    onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    this.startResult();
    return super.then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult> {
    return this.then(undefined, onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<T> {
    return this.then((value) => value).finally(onfinally ?? undefined);
  }
  /** The pending transport result. Used by list calls to defer the first request. */
  _handle(): Promise<APIResponseHandle<T>> {
    return this.handlePromise;
  }
  withResponse(): Promise<APIResponse<T>> {
    const result = this.result().then((value) => Object.freeze({ ...value, response: value.response.clone() }));
    // withResponse() is the observed branch. Mark the Promise subclass branch as
    // handled too so one shared rejection does not surface as an unhandled twin.
    void this.catch(() => undefined);
    return result;
  }
  asResponse(): Promise<Response> {
    return this.handlePromise.then(async (handle) => {
      // REST raw access transfers body ownership at headers and deliberately skips
      // parsing. GraphQL must parse first because a non-empty errors array fails on
      // every surface, including asResponse(). Neither path issues another request.
      await handle.prepareRaw();
      return handle.ownedStream ? handle.response : handle.response.clone();
    });
  }
  map<U>(transform: (value: T) => U | Promise<U>): APIPromise<U> {
    return new APIPromise(this.handlePromise.then((handle) => Object.freeze({
      ...handle,
      data: async () => transform(await handle.data()),
    })));
  }
}

Object.defineProperty(APIPromise, Symbol.species, { configurable: true, value: Promise });
