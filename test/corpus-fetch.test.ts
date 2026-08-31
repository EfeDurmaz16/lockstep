import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fetchCorpus } from "../src/corpus-fetch.js";
import { writeImmutableGenerated } from "../src/safe-write.js";

function root(): string {
  return mkdtempSync(join(tmpdir(), "lockstep-fetch-"));
}

function spec(title: string): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title, version: "1" },
    paths: { "/ok": { get: { responses: { "200": { description: "ok" } } } } },
  });
}

function manifest(dir: string, specs: unknown[]): string {
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ format: 1, dataset: "fetch-test-v1", updated: "2026-08-31", specs }));
  return path;
}

function remote(id: string): Record<string, unknown> {
  return {
    id,
    name: id,
    file: `raw/${id}.json`,
    url: `https://example.test/${id}.json`,
    kind: "test",
    why: "fetch test",
  };
}

function response(text: string, status = 200): Response {
  return new Response(text, { status, headers: { "content-type": "application/json" } });
}

function fakeFetch(fn: (url: string) => Response | Promise<Response>): typeof fetch {
  return (async (input: string | URL | Request) => fn(String(input))) as typeof fetch;
}

function objectPath(dir: string, lockName: string, id: string): string {
  const lock = JSON.parse(readFileSync(join(dir, lockName), "utf8")) as { entries: { id: string; rawSha256: string }[] };
  const entry = lock.entries.find((item) => item.id === id);
  if (!entry) throw new Error(`missing lock entry ${id}`);
  return join(dir, "corpus/objects/sha256", entry.rawSha256);
}

describe("frozen corpus fetch", () => {
  it("writes a byte-deterministic lock and then reuses the locked cache without network", async () => {
    const dir = root();
    writeFileSync(join(dir, "fixture.json"), spec("Fixture"));
    const path = manifest(dir, [
      { id: "fixture", name: "Fixture", file: "fixture.json", kind: "test", why: "local" },
      remote("remote"),
    ]);
    const first = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch(() => response(spec("Remote"))),
    });
    expect(first.ok).toBe(true);
    expect(first.lockUpdated).toBe(true);
    const lockBytes = readFileSync(join(dir, "lock.json"));

    const second = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch(() => response(spec("Remote"))),
    });
    expect(second.ok).toBe(true);
    expect(readFileSync(join(dir, "lock.json"))).toEqual(lockBytes);

    let calls = 0;
    const frozen = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      fetchImpl: fakeFetch(() => {
        calls += 1;
        throw new Error("network must not be used");
      }),
    });
    expect(frozen.ok).toBe(true);
    expect(frozen.cached).toBe(1);
    expect(frozen.fetched).toBe(0);
    expect(calls).toBe(0);
  });

  it("does not admit upstream bytes that differ from the frozen lock", async () => {
    const dir = root();
    const path = manifest(dir, [remote("remote")]);
    await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch(() => response(spec("Original"))),
    });
    const lock = readFileSync(join(dir, "lock.json"));
    unlinkSync(objectPath(dir, "lock.json", "remote"));
    const report = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      fetchImpl: fakeFetch(() => response(spec("Changed"))),
    });
    expect(report.ok).toBe(false);
    expect(report.failures[0]?.error).toContain("content changed");
    expect(existsSync(objectPath(dir, "lock.json", "remote"))).toBe(false);
    expect(readFileSync(join(dir, "lock.json"))).toEqual(lock);
  });

  it("publishes neither files nor lock when a multi-entry refresh is incomplete", async () => {
    const dir = root();
    const path = manifest(dir, [remote("one"), remote("two")]);
    await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch((url) => response(spec(url.includes("one") ? "One" : "Two"))),
    });
    const oldLock = readFileSync(join(dir, "lock.json"));
    const oldOnePath = objectPath(dir, "lock.json", "one");
    const oldTwoPath = objectPath(dir, "lock.json", "two");
    const oldOne = readFileSync(oldOnePath);
    const oldTwo = readFileSync(oldTwoPath);
    const report = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch((url) => url.includes("one") ? response(spec("One changed")) : response("unavailable", 503)),
    });
    expect(report.ok).toBe(false);
    expect(report.lockUpdated).toBe(false);
    expect(readFileSync(join(dir, "lock.json"))).toEqual(oldLock);
    expect(readFileSync(oldOnePath)).toEqual(oldOne);
    expect(readFileSync(oldTwoPath)).toEqual(oldTwo);
  });

  it("keeps the old dataset active when immutable object promotion fails midway", async () => {
    const dir = root();
    const path = manifest(dir, [remote("one"), remote("two")]);
    await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch((url) => response(spec(url.includes("one") ? "One" : "Two"))),
    });
    const oldLock = readFileSync(join(dir, "lock.json"));
    const oldOne = objectPath(dir, "lock.json", "one");
    const oldTwo = objectPath(dir, "lock.json", "two");
    let writes = 0;
    const report = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch((url) => response(spec(url.includes("one") ? "One changed" : "Two changed"))),
      writeObject: (objectRoot, relative, contents, message) => {
        writes += 1;
        if (writes === 2) throw new Error("injected object promotion failure");
        writeImmutableGenerated(objectRoot, relative, contents, message);
      },
    });
    expect(report.ok).toBe(false);
    expect(report.lockUpdated).toBe(false);
    expect(report.failures.some((failure) => failure.error.includes("injected object promotion failure"))).toBe(true);
    expect(readFileSync(join(dir, "lock.json"))).toEqual(oldLock);
    expect(existsSync(oldOne)).toBe(true);
    expect(existsSync(oldTwo)).toBe(true);
  });

  it("rejects semantic duplicates at different URLs", async () => {
    const dir = root();
    const path = manifest(dir, [remote("one"), remote("two")]);
    const json = spec("Same");
    const yaml = `openapi: 3.0.3\ninfo:\n  title: Same\n  version: "1"\npaths:\n  /ok:\n    get:\n      responses:\n        "200":\n          description: ok\n`;
    const report = await fetchCorpus(path, {
      root: dir,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch((url) => response(url.includes("one") ? json : yaml)),
    });
    expect(report.ok).toBe(false);
    expect(report.failures.some((failure) => failure.error.includes("same canonical OpenAPI document"))).toBe(true);
    expect(existsSync(join(dir, "lock.json"))).toBe(false);
    expect(existsSync(join(dir, "corpus/objects"))).toBe(false);
  });

  it("fails closed on invalid or oversized documents", async () => {
    const invalidRoot = root();
    const invalid = await fetchCorpus(manifest(invalidRoot, [remote("invalid")]), {
      root: invalidRoot,
      lockPath: "lock.json",
      updateLock: true,
      fetchImpl: fakeFetch(() => response("<html>not an API</html>")),
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.failures[0]?.error).toMatch(/OpenAPI object|openapi or swagger/);

    const largeRoot = root();
    const large = await fetchCorpus(manifest(largeRoot, [remote("large")]), {
      root: largeRoot,
      lockPath: "lock.json",
      updateLock: true,
      maxBytes: 32,
      fetchImpl: fakeFetch(() => response(spec("Far too large"))),
    });
    expect(large.ok).toBe(false);
    expect(large.failures[0]?.error).toContain("byte limit");
  });
});
