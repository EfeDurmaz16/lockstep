// Behavior vectors of the kit runtime core (design-pr7 stage R1): JSON files in test/fixtures/kit-runtime/vectors, one
// behavior each. They live here and not in runtime/vectors/agent because runtime/vectors/** is frozen by the sha256 in
// bench/data/gates/pr6.json. Kinds:
//   invoke + subject "pure": invoke() on a planned table against the scripted fake bridge (logic above the bridge only);
//   invoke + subject "wire": invoke() through createTsBridge and the real TypeScript client of the generated Harbor kit,
//     on wirekit's recording server, so every count is a count of requests on a real socket;
//   sanitize, coerce, target: the pure functions untrusted(), coerceText() and resolveTarget().
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveTarget } from "../src/kit-runtime/core/credentials.js";
import { createDeadline } from "../src/kit-runtime/core/deadline.js";
import { FailureError } from "../src/kit-runtime/core/errors.js";
import { invoke, type InvokeContext } from "../src/kit-runtime/core/invoke.js";
import type { IdentityRow, KitTable, UseRow } from "../src/kit-runtime/core/row.js";
import { argsDigest } from "../src/kit-runtime/core/safety.js";
import { untrusted, type UntrustedOptions } from "../src/kit-runtime/core/sanitize.js";
import { coerceText } from "../src/kit-runtime/core/coerce.js";
import { createTsBridge } from "../src/kit-runtime/core/ts-bridge.js";
import { validateInput, type RawArgs } from "../src/kit-runtime/core/validate.js";
import { headers, startRecordingServer, type RecordingServer, type Script } from "../src/wirekit/index.js";
import { consentOf, contextOf, fakeBridge, generatedKit, planTable, rowOf, specFor, targetOf, typesOfTable, type FakeStep, type GeneratedKit } from "./fixtures/kit-runtime/harness.js";

const DIR = "test/fixtures/kit-runtime/vectors";

type TableId = "harbor" | "money-moves" | "page-styles" | "adyen-checkout";
interface ConsentSpec { surface?: "cli" | "mcp"; yes?: boolean; typed?: string; approval?: { id: string; argsDigest: "match" | "other" }; readOnly?: boolean; interactive?: boolean; preApproved?: boolean }
interface ContextSpec {
  surface?: "cli" | "mcp";
  mode?: InvokeContext["mode"];
  consent?: ConsentSpec;
  dryRun?: boolean;
  idempotencyKey?: string;
  maxRetries?: number;
  strip?: boolean;
  deadlineMs?: number;
  alias?: string;
  paging?: InvokeContext["paging"];
  target?: { credential?: boolean; production?: boolean; extra?: Record<string, string>; baseUrl?: string };
}
interface RequestExpect { method?: string; path?: string; query?: Record<string, string>; header?: Record<string, string | null>; body?: unknown }
interface InvokeVector {
  id: string;
  kind: "invoke";
  subject: "pure" | "wire";
  why: string;
  table: TableId;
  op: string;
  raw: RawArgs;
  context?: ContextSpec;
  bridge?: FakeStep[];
  script?: Script;
  expect: { ok: boolean; failure?: Record<string, unknown>; data?: unknown; meta?: Record<string, unknown>; bridgeCalls?: number; bridgeOptions?: Array<Record<string, unknown>>; exchanges?: number; requests?: RequestExpect[]; elapsedMs?: { min?: number; max?: number }; warnings?: string[] };
}
interface SanitizeVector { id: string; kind: "sanitize"; why: string; input: string; target: "terminal" | "model"; options?: UntrustedOptions; expect: { output: string } }
interface CoerceVector { id: string; kind: "coerce"; why: string; use: UseRow; text: string; expect: { ok: true; value: unknown } | { ok: false } }
interface TargetVector {
  id: string;
  kind: "target";
  why: string;
  flags?: { baseUrl?: string; profile?: string };
  env?: Record<string, string>;
  stdinToken?: string;
  profiles?: Record<string, { baseUrl?: string; credential?: string; origin?: string }>;
  expect: { failure?: string; baseUrl?: string; baseUrlSource?: string; credentialSource?: string | null; production?: boolean };
}
type Vector = InvokeVector | SanitizeVector | CoerceVector | TargetVector;

const vectors: Vector[] = readdirSync(DIR).filter((name) => name.endsWith(".json")).sort().map((name) => {
  const vector = JSON.parse(readFileSync(join(DIR, name), "utf8")) as Vector;
  if (`${vector.id}.json` !== name) throw new Error(`${name}: the id must match the file name`);
  return vector;
});

const TABLE_SPECS: Record<TableId, () => string | undefined> = {
  harbor: () => specFor("harbor"),
  "money-moves": () => specFor("money-moves"),
  "page-styles": () => specFor("page-styles"),
  "adyen-checkout": () => specFor("adyen-checkout"),
};
const tableOf = (id: TableId): KitTable => planTable(TABLE_SPECS[id]()!);

function consent(spec: ConsentSpec | undefined, surface: "cli" | "mcp", digest: () => string) {
  const approval = spec?.approval ? { id: spec.approval.id, argsDigest: spec.approval.argsDigest === "match" ? digest() : "0".repeat(64) } : undefined;
  return consentOf({
    surface: spec?.surface ?? surface,
    yes: spec?.yes ?? false,
    ...(spec?.typed !== undefined ? { typed: spec.typed } : {}),
    ...(approval ? { approval } : {}),
    readOnly: spec?.readOnly ?? false,
    interactive: spec?.interactive ?? false,
    preApproved: spec?.preApproved ?? false,
  });
}

function contextFor(vector: InvokeVector, table: KitTable, sdk: InvokeContext["sdk"], baseUrl: string): InvokeContext {
  const spec = vector.context ?? {};
  const surface = spec.surface ?? "cli";
  const row = rowOf(table, vector.op);
  const digest = (): string => {
    const valid = validateInput(row, vector.raw, typesOfTable(table));
    if (!valid.ok) throw new Error(`${vector.id}: an approval "match" needs a valid input`);
    return argsDigest(row, valid.input);
  };
  const target = targetOf(spec.target?.baseUrl ?? baseUrl, {
    credential: spec.target?.credential === false ? undefined : { env: table.identity.credentialEnv, value: "sk_test_runtime_core_0001", source: "env" },
    ...(spec.target?.production !== undefined ? { production: spec.target.production } : {}),
    ...(spec.target?.extra ? { extra: spec.target.extra } : {}),
  });
  return contextOf(table, sdk, target, {
    surface,
    mode: spec.mode ?? "call",
    consent: consent(spec.consent, surface, digest),
    dryRun: spec.dryRun ?? false,
    strip: spec.strip ?? false,
    deadline: createDeadline(spec.deadlineMs ?? 10_000),
    ...(spec.idempotencyKey !== undefined ? { idempotencyKey: spec.idempotencyKey } : {}),
    ...(spec.maxRetries !== undefined ? { maxRetries: spec.maxRetries } : {}),
    ...(spec.alias !== undefined ? { alias: spec.alias } : {}),
    ...(spec.paging ? { paging: spec.paging } : {}),
  });
}

function checkResult(vector: InvokeVector, result: Awaited<ReturnType<typeof invoke>>): void {
  const want = vector.expect;
  expect(result.ok, `${vector.id}: ${vector.why}\n${JSON.stringify(result.ok ? result.meta : result.failure)}`).toBe(want.ok);
  if (want.failure) expect(result.ok ? undefined : result.failure).toMatchObject(want.failure);
  if (want.data !== undefined) expect(result.ok ? result.data : undefined).toEqual(want.data);
  if (want.meta) expect(result.meta).toMatchObject(want.meta);
  if (want.warnings) expect(result.meta.warnings.map((warning) => warning.kind).sort()).toEqual([...want.warnings].sort());
}

const pure = vectors.filter((vector): vector is InvokeVector => vector.kind === "invoke" && vector.subject === "pure");
const wire = vectors.filter((vector): vector is InvokeVector => vector.kind === "invoke" && vector.subject === "wire");

describe("the vector set", () => {
  it("holds about 60 vectors with a reason each, wire ones for the bridge", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(55);
    expect(wire.length).toBeGreaterThanOrEqual(12);
    for (const vector of vectors) expect(vector.why.length, vector.id).toBeGreaterThan(10);
  });
});

describe.each(pure.map((vector) => [vector.id, vector] as const))("pure vector %s", (_id, vector) => {
  it("holds", async () => {
    const table = tableOf(vector.table);
    const bridge = fakeBridge(vector.bridge ?? [{ value: {} }]);
    const result = await invoke(rowOf(table, vector.op), vector.raw, contextFor(vector, table, bridge, "https://api.example.com"));
    checkResult(vector, result);
    if (vector.expect.bridgeCalls !== undefined) expect(bridge.calls.length, `${vector.id}: bridge calls`).toBe(vector.expect.bridgeCalls);
    vector.expect.bridgeOptions?.forEach((options, at) => expect(bridge.calls[at]?.options, `${vector.id}: bridge call ${at}`).toMatchObject(options));
  });
});

describe("wire vectors on the Harbor kit", () => {
  let kit: GeneratedKit;
  let server: RecordingServer;
  beforeAll(async () => {
    kit = await generatedKit(specFor("harbor")!, "lockstep-kit-runtime-vectors-");
    server = await startRecordingServer();
  }, 120_000);
  afterAll(async () => {
    await server?.close();
    kit?.cleanup();
  });

  it.each(wire.map((vector) => [vector.id, vector] as const))("%s", async (_id, vector) => {
    server.reset();
    server.load(vector.script ?? { steps: [] });
    const table = tableOf(vector.table);
    const client = new kit.Client({ baseUrl: server.url, apiKey: "sk_client_placeholder_0001" });
    const bridge = createTsBridge(client, { operation: (key) => Promise.resolve(table.operations.find((row) => row.key === key)) });
    const started = performance.now();
    const result = await invoke(rowOf(table, vector.op), vector.raw, contextFor(vector, table, bridge, server.url));
    const elapsed = performance.now() - started;
    checkResult(vector, result);
    const seen = server.exchanges();
    if (vector.expect.exchanges !== undefined) expect(seen.length, `${vector.id}: requests on the socket`).toBe(vector.expect.exchanges);
    vector.expect.requests?.forEach((want, at) => {
      const request = seen[at]?.request;
      expect(request, `${vector.id}: request ${at}`).toBeDefined();
      if (want.method) expect(request!.method).toBe(want.method);
      if (want.path) expect(request!.path).toBe(want.path);
      for (const [name, value] of Object.entries(want.query ?? {})) expect(new URLSearchParams(request!.query).get(name), `${vector.id}: query ${name}`).toBe(value);
      for (const [name, value] of Object.entries(want.header ?? {})) expect(headers(request!, name)[0] ?? null, `${vector.id}: header ${name}`).toBe(value);
      if (want.body !== undefined) expect(JSON.parse(Buffer.from(request!.bodyBase64, "base64").toString("utf8"))).toEqual(want.body);
    });
    if (vector.expect.elapsedMs?.min !== undefined) expect(elapsed).toBeGreaterThanOrEqual(vector.expect.elapsedMs.min);
    if (vector.expect.elapsedMs?.max !== undefined) expect(elapsed).toBeLessThanOrEqual(vector.expect.elapsedMs.max);
  }, 30_000);
});

describe.each(vectors.filter((vector): vector is SanitizeVector => vector.kind === "sanitize").map((vector) => [vector.id, vector] as const))("sanitize vector %s", (_id, vector) => {
  it("holds", () => {
    expect(untrusted(vector.input, vector.target, vector.options ?? {}), vector.why).toBe(vector.expect.output);
  });
});

describe.each(vectors.filter((vector): vector is CoerceVector => vector.kind === "coerce").map((vector) => [vector.id, vector] as const))("coerce vector %s", (_id, vector) => {
  it("holds", () => {
    const result = coerceText(vector.text, vector.use, () => {
      throw new Error("coerce vectors use scalars only");
    });
    if (vector.expect.ok) expect(result, vector.why).toEqual({ ok: true, value: vector.expect.value });
    else expect(result.ok, vector.why).toBe(false);
  });
});

describe("target vectors", () => {
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-runtime-target-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const identity: IdentityRow = { ...tableOf("harbor").identity, baseUrl: "https://api.harbor.example", servers: [{ url: "https://api.harbor.example", production: true }] };

  it.each(vectors.filter((vector): vector is TargetVector => vector.kind === "target").map((vector) => [vector.id, vector] as const))("%s", (_id, vector) => {
    const configDir = join(scratch, vector.id);
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    if (vector.profiles) writeFileSync(join(configDir, "profiles.json"), JSON.stringify({ schema: "lockstep.profiles/1", profiles: vector.profiles }), { mode: 0o600 });
    const run = () => resolveTarget(identity, { flags: vector.flags ?? {}, env: vector.env ?? {}, configDir, ...(vector.stdinToken !== undefined ? { stdinToken: vector.stdinToken } : {}) });
    if (vector.expect.failure) {
      let reason: string | undefined;
      try {
        run();
      } catch (error) {
        if (!(error instanceof FailureError)) throw error;
        reason = error.failure.reason;
      }
      expect(reason, vector.why).toBe(vector.expect.failure);
      return;
    }
    const target = run();
    if (vector.expect.baseUrl !== undefined) expect(target.baseUrl, vector.why).toBe(vector.expect.baseUrl);
    if (vector.expect.baseUrlSource !== undefined) expect(target.baseUrlSource, vector.why).toBe(vector.expect.baseUrlSource);
    if (vector.expect.credentialSource !== undefined) expect(target.credential?.source ?? null, vector.why).toBe(vector.expect.credentialSource);
    if (vector.expect.production !== undefined) expect(target.production, vector.why).toBe(vector.expect.production);
  });
});
