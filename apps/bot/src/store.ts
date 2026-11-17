// Storage port. The shape is the subset of a Cloudflare Workers KV namespace
// the App uses, so a KV binding satisfies it structurally and the in-memory
// store below satisfies it in tests and in the local dev server.
//
// Every record the App writes is written once per fact: a delivery claim, a
// dispatch record, a target outcome, a run index entry, a check run id.
// Nothing is read, changed, and written back. That matters because KV is eventually consistent and has no
// compare-and-set: two concurrent read-modify-write cycles would lose an
// update. The combined status is recomputed from GitHub on every completed
// run instead of being accumulated in storage.

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

// Workers KV refuses an expirationTtl below 60 seconds.
export const MIN_TTL_SECONDS = 60;

export class MemoryStore implements KeyValueStore {
  readonly #entries = new Map<string, { value: string; expiresAt: number | null }>();

  constructor(private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000)) {}

  async get(key: string): Promise<string | null> {
    const entry = this.#entries.get(key);
    if (entry === undefined) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= this.nowSeconds()) {
      this.#entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    const ttl = options?.expirationTtl;
    if (ttl !== undefined && ttl < MIN_TTL_SECONDS) {
      throw new RangeError(`expirationTtl must be at least ${MIN_TTL_SECONDS} seconds`);
    }
    this.#entries.set(key, { value, expiresAt: ttl === undefined ? null : this.nowSeconds() + ttl });
  }

  async delete(key: string): Promise<void> {
    this.#entries.delete(key);
  }

  keys(): string[] {
    return [...this.#entries.keys()].sort();
  }
}

export type TargetRecord =
  | { repo: string; workflow: string; outcome: "dispatched"; runId: number | null; htmlUrl: string | null }
  | { repo: string; workflow: string; outcome: "error"; message: string; retryable: boolean }
  // The dispatch request was sent and no answer came back (a timeout or a
  // dropped connection), so the workflow may have started. Never sent again.
  | { repo: string; workflow: string; outcome: "unknown"; message: string };

// Written before any workflow is started and never changed afterwards (a
// retry of the same dispatch writes the same content). Run ids and errors
// live in the per-target outcome records.
export type DispatchRecord = {
  v: 1;
  dispatchId: string;
  installationId: number;
  trigger: string;
  check: { repo: string; headSha: string; checkRunId: number | null } | null;
  targets: { repo: string; workflow: string }[];
  createdAt: number;
};

const DAY = 24 * 60 * 60;
export const RECORD_TTL_SECONDS = 30 * DAY;

function parseJson<T>(raw: string | null): T | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function repoKey(repo: string): string {
  return repo.toLowerCase();
}

// Typed keys over the port. Keys hold ids and repo names only, never tokens
// or payload content.
export class BotStore {
  // Keys being claimed right now in this isolate. Checked and set before the
  // first await, so two concurrent copies of one delivery in the same isolate
  // cannot both pass the get-then-put below. Copies landing in two isolates
  // at once can still both pass (KV has no compare-and-set); see the README
  // threat model.
  readonly #claiming = new Set<string>();

  constructor(readonly kv: KeyValueStore) {}

  // Replay protection. Two keys per delivery: the delivery id GitHub sends
  // (unsigned header) and the SHA-256 of the signed body. A replayed body under
  // a fresh delivery id still hits the body key.
  async claimDelivery(deliveryId: string, bodySha256: string, ttlSeconds: number): Promise<"claimed" | "duplicate"> {
    const ttl = Math.max(ttlSeconds, MIN_TTL_SECONDS);
    const keys = [`delivery:${deliveryId}`, `body:${bodySha256}`] as const;
    if (keys.some((key) => this.#claiming.has(key))) return "duplicate";
    for (const key of keys) this.#claiming.add(key);
    try {
      const [byId, byBody] = await Promise.all(keys.map((key) => this.kv.get(key)));
      if (byId !== null || byBody !== null) return "duplicate";
      await Promise.all([
        this.kv.put(keys[0], bodySha256, { expirationTtl: ttl }),
        this.kv.put(keys[1], deliveryId, { expirationTtl: ttl }),
      ]);
      return "claimed";
    } finally {
      for (const key of keys) this.#claiming.delete(key);
    }
  }

  // Called when processing failed so an operator redelivery can retry. Per
  // target dispatch keys keep a retry from running a workflow twice.
  async releaseDelivery(deliveryId: string, bodySha256: string): Promise<void> {
    await Promise.all([this.kv.delete(`delivery:${deliveryId}`), this.kv.delete(`body:${bodySha256}`)]);
  }

  async getTargetDispatch(dispatchId: string, repo: string, workflow: string): Promise<TargetRecord | null> {
    return parseJson<TargetRecord>(await this.kv.get(`target:${dispatchId}:${repoKey(repo)}:${workflow}`));
  }

  async putTargetDispatch(dispatchId: string, record: TargetRecord): Promise<void> {
    await this.kv.put(`target:${dispatchId}:${repoKey(record.repo)}:${record.workflow}`, JSON.stringify(record), {
      expirationTtl: RECORD_TTL_SECONDS,
    });
  }

  async getCheckRunId(dispatchId: string): Promise<number | null> {
    const raw = await this.kv.get(`check:${dispatchId}`);
    if (raw === null) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  async putCheckRunId(dispatchId: string, checkRunId: number): Promise<void> {
    await this.kv.put(`check:${dispatchId}`, String(checkRunId), { expirationTtl: RECORD_TTL_SECONDS });
  }

  async putDispatch(record: DispatchRecord): Promise<void> {
    await this.kv.put(`dispatch:${record.dispatchId}`, JSON.stringify(record), { expirationTtl: RECORD_TTL_SECONDS });
  }

  async getDispatch(dispatchId: string): Promise<DispatchRecord | null> {
    const record = parseJson<DispatchRecord>(await this.kv.get(`dispatch:${dispatchId}`));
    return record !== null && record.v === 1 ? record : null;
  }

  async indexRun(repo: string, runId: number, dispatchId: string): Promise<void> {
    await this.kv.put(`run:${repoKey(repo)}:${runId}`, dispatchId, { expirationTtl: RECORD_TTL_SECONDS });
  }

  async dispatchForRun(repo: string, runId: number): Promise<string | null> {
    return this.kv.get(`run:${repoKey(repo)}:${runId}`);
  }

  // Installations removed by the customer. A tombstone keeps a stale config
  // binding from acting for an uninstalled account until the operator removes it.
  async markUninstalled(installationId: number): Promise<void> {
    await this.kv.put(`uninstalled:${installationId}`, "1");
  }

  async isUninstalled(installationId: number): Promise<boolean> {
    return (await this.kv.get(`uninstalled:${installationId}`)) !== null;
  }
}
