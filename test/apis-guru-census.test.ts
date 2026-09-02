import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APIS_GURU_LIST_URL,
  createApisGuruCensusLock,
  formatApisGuruCensus,
  formatApisGuruCensusLock,
  parseApisGuruCensusLock,
  parseApisGuruList,
  runApisGuruCensus,
} from "../src/apis-guru-census.js";

function root(): string {
  return mkdtempSync(join(tmpdir(), "lockstep-apis-guru-"));
}

function version(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    updated: "2026-08-31T00:00:00.000Z",
    swaggerUrl: "https://api.apis.guru/v2/specs/example.com/1/openapi.json",
    openapiVer: "3.0.3",
    ...overrides,
  };
}

function api(preferred = "1", preferredValue: Record<string, unknown> = version()): Record<string, unknown> {
  return { preferred, versions: { [preferred]: preferredValue } };
}

function catalog(value: Record<string, unknown>): Buffer {
  return Buffer.from(JSON.stringify(value));
}

function response(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes, {
    status,
    headers: { "content-type": "application/json", "content-length": String(bytes.byteLength) },
  });
}

function fakeFetch(fn: (url: string, init: RequestInit | undefined) => Response | Promise<Response>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => fn(String(input), init)) as typeof fetch;
}

describe("APIs.guru preferred census", () => {
  it("self-verifies the tracked preferred census denominator", async () => {
    const report = await runApisGuruCensus("corpus/apis-guru-census-lock.json");
    expect(report.updated).toBe(false);
    expect(report.apiCount).toBe(2_529);
    expect(report.uniqueDocumentUrls).toBe(2_529);
    expect(report.duplicateUrlCount).toBe(0);
    expect(report.sourceSha256).toBe("dfac835d2d1f13dfdb82723d72be1acf567df53c1b710bf6d68e28b795696e66");
  });

  it("reports offline verification as an uncompared census instead of an empty diff", async () => {
    const report = await runApisGuruCensus("corpus/apis-guru-census-lock.json");
    expect(report.mode).toBe("offline-lock");
    expect(report.changes).toBeUndefined();
    const text = formatApisGuruCensus(report);
    expect(text).toContain("changes not compared; rerun with --update-lock");
    expect(text).not.toContain("changes +0 -0 ~0");
    expect(text).not.toContain("PASS");
    expect(report).not.toHaveProperty("ok");
  });

  it("rejects a lock identity the live catalog would refuse", () => {
    const lock = createApisGuruCensusLock(catalog({ "a.example": api() }));
    const tampered = { ...lock, entries: [{ ...lock.entries[0], apiId: "a.example\n  lock verified elsewhere" }] };
    expect(() => parseApisGuruCensusLock(JSON.stringify(tampered))).toThrow(/printable/);
    expect(() => parseApisGuruList(catalog({ "a.example\n": api() }))).toThrow(/printable/);
  });

  it("selects exactly each API's preferred JSON document and sorts exact identities", () => {
    const bytes = catalog({
      "z.example": api("2", version({
        swaggerUrl: "https://api.apis.guru/v2/specs/z.example/2/openapi.json",
        openapiVer: "3.1.0",
      })),
      "a.example:events": {
        preferred: "1",
        versions: {
          "0": version({ swaggerUrl: "https://api.apis.guru/v2/specs/a.example/events/0/swagger.json" }),
          "1": version({ swaggerUrl: "https://api.apis.guru/v2/specs/a.example/events/1/openapi.json" }),
        },
      },
    });
    expect(parseApisGuruList(bytes)).toEqual([
      expect.objectContaining({
        apiId: "a.example:events",
        preferredVersion: "1",
        documentUrl: "https://api.apis.guru/v2/specs/a.example/events/1/openapi.json",
      }),
      expect.objectContaining({ apiId: "z.example", preferredVersion: "2", openapiVersion: "3.1.0" }),
    ]);
  });

  it("keeps semantic entry evidence stable when JSON property order changes", () => {
    const first = createApisGuruCensusLock(catalog({ "a.example": api() }));
    const secondBytes = Buffer.from(JSON.stringify({
      "a.example": {
        versions: {
          "1": {
            openapiVer: "3.0.3",
            swaggerUrl: "https://api.apis.guru/v2/specs/example.com/1/openapi.json",
            updated: "2026-08-31T00:00:00.000Z",
          },
        },
        preferred: "1",
      },
    }));
    const second = createApisGuruCensusLock(secondBytes);
    expect(second.entries).toEqual(first.entries);
    expect(second.entriesSha256).toBe(first.entriesSha256);
    expect(second.source.rawSha256).not.toBe(first.source.rawSha256);
  });

  it.each([
    ["missing preferred", { "bad.example": { versions: { "1": version() } } }, /preferred/],
    ["missing versions", { "bad.example": { preferred: "1" } }, /versions/],
    ["missing preferred version", { "bad.example": { preferred: "2", versions: { "1": version() } } }, /missing preferred version/],
  ])("fails closed for %s", (_case, value, expected) => {
    expect(() => parseApisGuruList(catalog(value))).toThrow(expected);
  });

  it.each([
    "http://api.apis.guru/v2/specs/example.com/1/openapi.json",
    "https://user:pass@api.apis.guru/v2/specs/example.com/1/openapi.json",
    "https://api.apis.guru/v2/specs/example.com/1/openapi.json?token=secret",
    "https://api.apis.guru/v2/specs/example.com/1/openapi.json#latest",
    "https://example.com/v2/specs/example.com/1/openapi.json",
    "https://api.apis.guru:444/v2/specs/example.com/1/openapi.json",
    "https://api.apis.guru/v2/list.json",
    "https://api.apis.guru/v2/specs/example.com/1/openapi.yaml",
  ])("rejects non-canonical document URL %s", (url) => {
    expect(() => parseApisGuruList(catalog({ "bad.example": api("1", version({ swaggerUrl: url })) }))).toThrow(/credential-free APIs.guru JSON document URL/);
  });

  it("preserves duplicate document URLs as separate identities and reports them", () => {
    const shared = version();
    const lock = createApisGuruCensusLock(catalog({
      "alias-a.example": api("1", shared),
      "alias-b.example": api("1", shared),
    }));
    expect(lock.apiCount).toBe(2);
    expect(lock.uniqueDocumentUrls).toBe(1);
    expect(lock.duplicateUrlCount).toBe(1);
    expect(lock.entries.map((entry) => entry.apiId)).toEqual(["alias-a.example", "alias-b.example"]);
  });

  it("refreshes through one exact non-redirecting catalog request and no spec requests", async () => {
    const dir = root();
    const bytes = catalog({ "a.example": api() });
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const report = await runApisGuruCensus("census.json", {
      root: dir,
      updateLock: true,
      fetchImpl: fakeFetch((url, init) => {
        calls.push({ url, init });
        return response(bytes);
      }),
    });
    expect(report.mode).toBe("live-refresh");
    expect(report.sourceObserved).toBe(true);
    expect(report.updated).toBe(true);
    expect(report.changes).toEqual({ added: ["a.example"], removed: [], changed: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(APIS_GURU_LIST_URL);
    expect(calls[0]?.init?.redirect).toBe("manual");
    expect(readFileSync(join(dir, "census.json"), "utf8")).toBe(formatApisGuruCensusLock(createApisGuruCensusLock(bytes)));
  });

  it("leaves the previous lock unchanged when refresh input is invalid", async () => {
    const dir = root();
    const path = join(dir, "census.json");
    const original = formatApisGuruCensusLock(createApisGuruCensusLock(catalog({ "a.example": api() })));
    writeFileSync(path, original);
    await expect(runApisGuruCensus("census.json", {
      root: dir,
      updateLock: true,
      fetchImpl: fakeFetch(() => response(catalog({ "bad.example": { preferred: "1", versions: {} } }))),
    })).rejects.toThrow(/missing preferred version/);
    expect(readFileSync(path, "utf8")).toBe(original);
  });

  it("refuses API identity removals until they are explicitly accepted", async () => {
    const dir = root();
    const path = join(dir, "census.json");
    const originalBytes = catalog({
      "a.example": api("1", version({ swaggerUrl: "https://api.apis.guru/v2/specs/a.example/1/openapi.json" })),
      "b.example": api("1", version({ swaggerUrl: "https://api.apis.guru/v2/specs/b.example/1/openapi.json" })),
    });
    writeFileSync(path, formatApisGuruCensusLock(createApisGuruCensusLock(originalBytes)));
    const before = readFileSync(path);
    const reduced = catalog({
      "a.example": api("1", version({ swaggerUrl: "https://api.apis.guru/v2/specs/a.example/1/openapi.json" })),
    });
    const fetchImpl = fakeFetch(() => response(reduced));
    await expect(runApisGuruCensus("census.json", { root: dir, updateLock: true, fetchImpl }))
      .rejects.toThrow(/removed 1 API identities/);
    expect(readFileSync(path)).toEqual(before);

    const accepted = await runApisGuruCensus("census.json", {
      root: dir,
      updateLock: true,
      acceptRemovals: true,
      fetchImpl,
    });
    expect(accepted.changes?.removed).toEqual(["b.example"]);
    expect(accepted.updated).toBe(true);
  });

  it("refuses redirects, failed responses, and oversized bodies", async () => {
    const dir = root();
    await expect(runApisGuruCensus("redirect.json", {
      root: dir,
      updateLock: true,
      fetchImpl: fakeFetch(() => response(Buffer.alloc(0), 302)),
    })).rejects.toThrow(/HTTP 302/);
    await expect(runApisGuruCensus("failed.json", {
      root: dir,
      updateLock: true,
      fetchImpl: fakeFetch(() => response(Buffer.from("unavailable"), 503)),
    })).rejects.toThrow(/HTTP 503/);
    await expect(runApisGuruCensus("large.json", {
      root: dir,
      updateLock: true,
      maxBytes: 16,
      fetchImpl: fakeFetch(() => response(catalog({ "a.example": api() }))),
    })).rejects.toThrow(/exceeds 16 bytes/);
  });

  it("rejects tampered counts, entries, digests, sorting, and unknown fields", () => {
    const lock = createApisGuruCensusLock(catalog({
      "a.example": api("1", version({ swaggerUrl: "https://api.apis.guru/v2/specs/a.example/1/openapi.json" })),
      "b.example": api("1", version({ swaggerUrl: "https://api.apis.guru/v2/specs/b.example/1/openapi.json" })),
    }));
    const cases: [string, unknown][] = [
      ["count", { ...lock, apiCount: 1 }],
      ["entry", { ...lock, entries: [{ ...lock.entries[0], updated: "changed" }, lock.entries[1]] }],
      ["digest", { ...lock, entriesSha256: "0".repeat(64) }],
      ["source digest", { ...lock, source: { ...lock.source, rawSha256: "0".repeat(64), bytes: 1 } }],
      ["sorting", { ...lock, entries: [...lock.entries].reverse() }],
      ["unknown", { ...lock, surprise: true }],
    ];
    for (const [label, value] of cases) {
      expect(() => parseApisGuruCensusLock(JSON.stringify(value)), label).toThrow();
    }
  });

  it("does not rewrite a byte-identical lock and verifies offline without network", async () => {
    const dir = root();
    const bytes = catalog({ "a.example": api() });
    const fetchImpl = fakeFetch(() => response(bytes));
    const first = await runApisGuruCensus("census.json", { root: dir, updateLock: true, fetchImpl });
    const before = readFileSync(join(dir, "census.json"));
    const second = await runApisGuruCensus("census.json", { root: dir, updateLock: true, fetchImpl });
    let offlineCalls = 0;
    const offline = await runApisGuruCensus("census.json", {
      root: dir,
      fetchImpl: fakeFetch(() => {
        offlineCalls += 1;
        throw new Error("offline verification must not fetch");
      }),
    });
    expect(first.updated).toBe(true);
    expect(second.updated).toBe(false);
    expect(second.changes).toEqual({ added: [], removed: [], changed: [] });
    expect(offline.updated).toBe(false);
    expect(offline.mode).toBe("offline-lock");
    expect(offline.sourceObserved).toBe(false);
    expect(offlineCalls).toBe(0);
    expect(readFileSync(join(dir, "census.json"))).toEqual(before);
  });
});
