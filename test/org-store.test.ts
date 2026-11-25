import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { factStoreFromSnapshot, memoryFactStore, OfflineMiss, openFactStore, readThrough, storeKeyTtl, type StoreKey } from "../src/org/store.js";

const dir = mkdtempSync(join(tmpdir(), "lockstep-org-store-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SHA = "2d5f235414a16815a08e5c640abd1fc752dc4747";

describe("org fact store", () => {
  it("puts and gets values, and keeps them on disk for the next store", () => {
    let now = new Date("2026-11-18T10:00:00Z");
    const store = openFactStore({ dir, now: () => now });
    const file: StoreKey = { kind: "file", repo: "jotform/jotform-api-nodejs", sha: SHA, path: "package.json" };
    expect(store.get(file)).toBeUndefined();
    store.put(file, { text: "{}" });
    expect(store.get(file)).toEqual({ value: { text: "{}" }, storedAt: "2026-11-18T10:00:00.000Z", fresh: true });
    now = new Date("2030-01-01T00:00:00Z");
    const again = openFactStore({ dir, now: () => now });
    // A key with a sha never expires.
    expect(again.get(file)).toMatchObject({ value: { text: "{}" }, fresh: true });
    expect(readdirSync(join(dir, "v1", "file")).length).toBe(1);
  });

  // Review of 2026-11-25: every value a run read was kept in two maps until the process exited (datadog replayed at
  // about 1 GB). A store on disk now reads each value from its file, so the file, not memory, is what a get returns.
  it("keeps no value in memory when it lives on disk, and still snapshots what the run touched", () => {
    const now = new Date("2026-11-18T10:00:00Z");
    const own = mkdtempSync(join(dir, "nomemory-"));
    const store = openFactStore({ dir: own, now: () => now });
    const kept: StoreKey = { kind: "file", repo: "acme/acme-node", sha: SHA, path: "openapi.yaml" };
    const gone: StoreKey = { kind: "file", repo: "acme/acme-node", sha: SHA, path: "README.md" };
    store.put(kept, { text: "openapi: 3.1.0" });
    store.put(gone, { text: "# Acme" });
    const files = (): string[] => readdirSync(join(own, "v1", "file"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    expect(files()).toHaveLength(2);
    for (const file of files()) if (readFileSync(file, "utf8").includes("README.md")) rmSync(file);
    expect(store.get(gone)).toBeUndefined();
    expect(store.get(kept)).toMatchObject({ value: { text: "openapi: 3.1.0" } });
    expect(store.snapshot().entries.map((entry) => (entry.key as { path: string }).path)).toEqual(["openapi.yaml"]);
    // A store with no directory has nowhere else to keep a value.
    const memory = memoryFactStore(() => now);
    memory.put(kept, { text: "openapi: 3.1.0" });
    expect(memory.get(kept)).toMatchObject({ value: { text: "openapi: 3.1.0" } });
  });

  // One read-through rule for every reader (review of 2026-11-25: 17 hand-written copies, and some never kept a failure).
  it("reads through: a fresh or offline value, else fetch and store; a failure is kept only when asked", async () => {
    let now = new Date("2026-11-18T10:00:00Z");
    const own = mkdtempSync(join(dir, "through-"));
    const store = openFactStore({ dir: own, now: () => now });
    const tags: StoreKey = { kind: "tags", repo: "acme/acme-node" };
    let calls = 0;
    const fetch = async () => [{ name: `v${++calls}`, sha: SHA }];
    expect(await readThrough(store, tags, fetch)).toEqual([{ name: "v1", sha: SHA }]);
    expect(await readThrough(store, tags, fetch)).toEqual([{ name: "v1", sha: SHA }]);
    now = new Date("2026-11-20T10:00:00Z");
    expect(await readThrough(store, tags, fetch)).toEqual([{ name: "v2", sha: SHA }]);
    const page: StoreKey = { kind: "http", url: "HEAD https://github.com/acme/gone" };
    const boom = async (): Promise<{ status: number }> => {
      throw new Error("reset");
    };
    await expect(readThrough(store, page, boom)).rejects.toThrow("reset");
    expect(store.get(page)).toBeUndefined();
    expect(await readThrough(store, page, boom, () => ({ status: 0 }))).toEqual({ status: 0 });
    const offline = openFactStore({ dir: own, offline: true, now: () => now });
    expect(await readThrough(offline, page, boom)).toEqual({ status: 0 });
    await expect(readThrough(offline, { kind: "tags", repo: "acme/other" }, fetch)).rejects.toBeInstanceOf(OfflineMiss);
    expect(calls).toBe(2);
  });

  it("keeps a failure for a replay only: a live get treats it as a miss, on disk too, and a success replaces it", () => {
    const now = new Date("2026-11-18T10:00:00Z");
    const failDir = mkdtempSync(join(dir, "failures-"));
    const store = openFactStore({ dir: failDir, now: () => now });
    const key: StoreKey = { kind: "http", url: "HEAD https://github.com/acme/gone" };
    store.putFailure(key, { status: 0 });
    expect(store.get(key)).toBeUndefined();
    expect(openFactStore({ dir: failDir, now: () => now }).get(key)).toBeUndefined();
    const snapshot = store.snapshot();
    expect(snapshot.entries).toEqual([{ key, storedAt: "2026-11-18T10:00:00.000Z", failed: true, value: { status: 0 } }]);
    expect(factStoreFromSnapshot(JSON.parse(JSON.stringify(snapshot)), () => now).get(key)).toMatchObject({ value: { status: 0 }, failed: true });
    expect(openFactStore({ dir: failDir, offline: true, now: () => now }).get(key)).toMatchObject({ value: { status: 0 }, failed: true });
    store.put(key, { status: 404 });
    expect(store.get(key)).toMatchObject({ value: { status: 404 }, fresh: true });
    expect(store.get(key)?.failed).toBeUndefined();
  });

  it("expires package answers after 6 hours and listings, tags and pages after 24, never sha or version keys", () => {
    expect(storeKeyTtl({ kind: "pkg", system: "npm", name: "jotform" })).toBe(6 * 3_600_000);
    for (const key of [{ kind: "listing", login: "jotform" }, { kind: "http", url: "https://api.github.com/users/jotform" }, { kind: "tags", repo: "a/b" }] as StoreKey[]) expect(storeKeyTtl(key)).toBe(24 * 3_600_000);
    for (const key of [{ kind: "tree", repo: "a/b", sha: SHA }, { kind: "pkg-version", system: "npm", name: "x", version: "1.0.0" }, { kind: "commits", repo: "a/b", base: "v1", head: SHA }, { kind: "repo-facts", repo: "a/b", sha: SHA }] as StoreKey[]) {
      expect(storeKeyTtl(key)).toBeUndefined();
    }
    let now = new Date("2026-11-18T10:00:00Z");
    const store = memoryFactStore(() => now);
    store.put({ kind: "pkg", system: "npm", name: "jotform" }, { status: "published" });
    now = new Date("2026-11-18T15:59:00Z");
    expect(store.get({ kind: "pkg", system: "npm", name: "jotform" })?.fresh).toBe(true);
    now = new Date("2026-11-18T16:01:00Z");
    expect(store.get({ kind: "pkg", system: "npm", name: "jotform" })?.fresh).toBe(false);
  });

  it("keeps the ETag a listing was stored with", () => {
    const store = memoryFactStore(() => new Date("2026-11-18T10:00:00Z"));
    store.put({ kind: "listing", login: "jotform" }, { repos: [] }, 'W/"7fd720d5"');
    expect(store.get({ kind: "listing", login: "jotform" })).toMatchObject({ etag: 'W/"7fd720d5"', fresh: true });
  });

  it("round-trips a snapshot into an offline store that throws OfflineMiss on a miss", () => {
    const now = () => new Date("2026-11-18T10:00:00Z");
    const store = memoryFactStore(now);
    store.put({ kind: "tree", repo: "a/b", sha: SHA }, { entries: [{ path: "README.md", type: "blob" }], truncated: false });
    store.put({ kind: "pkg", system: "maven", name: "com.brevo:brevo" }, { status: "published", defaultVersion: "1.1.11" });
    const snapshot = JSON.parse(JSON.stringify(store.snapshot())) as unknown;
    const offline = factStoreFromSnapshot(snapshot, () => new Date("2027-01-01T00:00:00Z"));
    expect(offline.offline).toBe(true);
    expect(offline.get({ kind: "tree", repo: "a/b", sha: SHA })?.value).toEqual({ entries: [{ path: "README.md", type: "blob" }], truncated: false });
    // A stale entry is still served offline, marked not fresh.
    expect(offline.get({ kind: "pkg", system: "maven", name: "com.brevo:brevo" })).toMatchObject({ fresh: false, value: { defaultVersion: "1.1.11" } });
    expect(() => offline.get({ kind: "file", repo: "a/b", sha: SHA, path: "x" })).toThrow(OfflineMiss);
    expect(() => offline.get({ kind: "file", repo: "a/b", sha: SHA, path: "x" })).toThrow(/not in the snapshot: file a\/b@2d5f235414a1 x/);
    // Puts are ignored offline, and the snapshot of the offline run holds what it read.
    offline.put({ kind: "tags", repo: "a/b" }, []);
    expect(() => offline.get({ kind: "tags", repo: "a/b" })).toThrow(OfflineMiss);
    expect(offline.snapshot().entries.map((entry) => entry.key.kind)).toEqual(["pkg", "tree"]);
    expect(() => factStoreFromSnapshot({ schema: "other" }, now)).toThrow(/not a lockstep.fact-store\/v1 snapshot/);
  });

  it("reads only what is on disk when opened offline", () => {
    const offline = openFactStore({ dir, offline: true, now: () => new Date() });
    expect(offline.get({ kind: "file", repo: "jotform/jotform-api-nodejs", sha: SHA, path: "package.json" })?.value).toEqual({ text: "{}" });
    expect(() => offline.get({ kind: "listing", login: "nobody" })).toThrow(OfflineMiss);
  });
});
