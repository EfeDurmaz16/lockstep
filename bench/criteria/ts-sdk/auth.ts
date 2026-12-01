// ts-sdk auth rows (security): A2 every declared scheme reaches the wire where the spec says and a
// function credential is called per call and per attempt; A3 a webhook verifier ships when the API
// sends webhooks (valid accepted; tampered, stale and unsigned deliveries rejected with a typed error);
// A4 a path parameter cannot change the route, secrets stay out of errors and debug state, and no
// credential crosses origins on a redirect. All by behavior through the TS host.
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingServer, type OpBinding } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, writeFile } from "../../core/mutation.js";
import { roleWhere, type RoleBinding } from "../../core/roles.js";
import { deref, specOperation, specWebhookEvents, type SpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, wireCarries } from "../../core/wire.js";
import { tsBinding, tsProbe, tsWorker } from "./probe.js";
import { ref } from "./refs.js";
import { namedRoleWhere } from "./specread.js";
import { packageRootOf, tsPackage } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * The security schemes the spec declares (bench's own reading, AUTHORING rule 10), the ones the called
 * operation requires first (its own security, else the document's), then the rest in declaration order.
 * OpenAPI 3 components.securitySchemes or Swagger 2 securityDefinitions; undefined with no spec.
 */
function declaredSchemes(model: SpecModel | undefined, opKey?: string): Array<{ name: string; kind: string; in?: string; wire?: string; required?: boolean }> | undefined {
  if (!model) return undefined;
  const root = isJson(model.root) ? model.root : {};
  const components = isJson(root.components) ? root.components : {};
  const defs = isJson(components.securitySchemes) ? components.securitySchemes : isJson(root.securityDefinitions) ? root.securityDefinitions : {};
  const op = opKey ? specOperation(model, opKey.split("#")[0]!) : undefined;
  const raw = op && isJson(root.paths) && isJson(root.paths[op.path]) ? (root.paths[op.path] as Json)[op.method.toLowerCase()] : undefined;
  const requirement = (isJson(raw) && Array.isArray(raw.security) ? raw.security : Array.isArray(root.security) ? root.security : []) as unknown[];
  const required = requirement.flatMap((entry) => (isJson(entry) ? Object.keys(entry) : []));
  const names = [...new Set([...required.filter((name) => name in defs), ...Object.keys(defs)])];
  return names.map((name) => ({ ...schemeOf(model, defs[name], name), ...(required.includes(name) ? { required: true } : {}) }));
}

function schemeOf(model: SpecModel, raw: unknown, name: string): { name: string; kind: string; in?: string; wire?: string } {
  {
    const scheme = (deref(model.root, raw) ?? {}) as Json;
    const type = String(scheme.type ?? "").toLowerCase();
    const httpScheme = String(scheme.scheme ?? "").toLowerCase();
    if (type === "basic" || (type === "http" && httpScheme === "basic")) return { name, kind: "basic", in: "header", wire: "Authorization" };
    if (type === "apikey") return { name, kind: "apiKey", ...(typeof scheme.in === "string" ? { in: scheme.in } : {}), ...(typeof scheme.name === "string" ? { wire: scheme.name } : {}) };
    // http bearer (or another http scheme), oauth2 and openIdConnect all send Authorization: Bearer.
    return { name, kind: "bearer", in: "header", wire: "Authorization" };
  }
}

/** The scheme names an operation requires: its own security requirement, else the document's. */
function requiredSchemes(model: SpecModel, opKey: string): string[] {
  const root = isJson(model.root) ? model.root : {};
  const op = specOperation(model, opKey.split("#")[0]!);
  const raw = op && isJson(root.paths) && isJson(root.paths[op.path]) ? (root.paths[op.path] as Json)[op.method.toLowerCase()] : undefined;
  const requirement = (isJson(raw) && Array.isArray(raw.security) ? raw.security : Array.isArray(root.security) ? root.security : []) as unknown[];
  return requirement.flatMap((entry) => (isJson(entry) ? Object.keys(entry) : []));
}

/**
 * A bound operation that requires the named scheme: on a kit a get or list found in its manifest
 * (roleWhere); on an exemplar one of its usual roles, else the role its roles.json names for the scheme
 * ("scheme:<name>", bench.roles/v1 keeps any role key). Undefined when no bound operation requires it.
 */
function roleRequiring(ctx: Pick<RunContext, "role" | "subject" | "spec">, model: SpecModel, name: string): RoleBinding | undefined {
  const test = (opKey: string): boolean => requiredSchemes(model, opKey).includes(name);
  for (const role of ["get", "list"] as const) {
    const found = roleWhere(ctx, role, test);
    if (found && test(found.opKey)) return found;
  }
  return namedRoleWhere<RoleBinding>(ctx, ["create", "delete", `scheme:${name}`], test);
}

/** Credential options and return shapes tried for a rotating credential, most common first. */
const CALLABLE_FORMS: Array<{ option: string; shape: "str" | "credential" }> = [
  { option: "apiKey", shape: "str" },
  { option: "token", shape: "str" },
  { option: "auth", shape: "str" },
  { option: "auth", shape: "credential" },
];

// v2: the declared schemes are the spec's (ctx.spec(), AUTHORING rule 10), the ones the called operation
// requires first. v1 read the subject's ir.json, so on an exemplar (no ir.json, a pinned spec) the
// placement half was never read. The default credential is placed right when it lands where any scheme
// the operation's security requirement names puts it (OpenAPI lists alternatives: Stripe accepts basic
// or bearer), not only the first declared one.
// v3: every other declared scheme is exercised through a bound operation that requires it (roleRequiring).
// v2 said partial whenever the API declared more schemes than the called operation accepts, which reported
// a part that was never measured as a part that does not hold; a scheme that cannot be exercised is now
// unknown, one that no operation requires is left out, and one that is exercised counts.
// v4: a scheme counts as mapped only when the credential it carries is its own. Each configured
// credential is a distinct canary (bench-canary-0, bench-canary-1, ...); the call that needs a second
// scheme must carry a canary no other scheme carried. v3 only tested the Bearer prefix, so an SDK that
// sent the first scheme's key on the second scheme's operations passed.
export const a2 = defineCriterion({
  id: "ts-sdk/A2",
  area: "ts-sdk",
  // v5: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 5,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.anthropic("src/client.ts", 1927, "token cache invalidated and one retry on 401"),
    ref.azure("docs/typescript/design.md", 302, "TokenCredential"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const role = callRole(ctx);
    if (!role) return { na: "the API has no get or list operation to call" };
    const schemes = declaredSchemes(ctx.spec(), role.opKey);
    if (schemes && schemes.length === 0) return { na: "the API declares no security scheme" };
    return true;
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    const pkg = tsPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown(`no TypeScript binding or package for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const schemes = declaredSchemes(ctx.spec(), role.opKey);
    const ok = { steps: [{ match: role.match, respond: [role.ok()] }] };

    // The default credential lands where a scheme the operation's requirement names says.
    let placement: boolean | undefined;
    const exercised: string[] = [];
    const unmeasured: string[] = [];
    const misplaced: string[] = [];
    // The canary each scheme carried, and the distinct canaries the subject is configured with.
    const carried = new Map<string, string>();
    const configured = new Set(Object.values((ctx as OwnedRunContext).loadSpec("ts", {}).credentials ?? {}).filter((value) => /^bench-canary-\d+$/.test(value)));
    const canaryIn = (request: { headers: Array<[string, string]>; query: string } | undefined, entry: { kind: string; in?: string; wire?: string }): string | undefined => {
      if (!request) return undefined;
      const header = (name: string) => request.headers.find(([key]) => key === name.toLowerCase())?.[1] ?? "";
      const text = entry.kind === "bearer" || entry.kind === "basic" ? header("authorization") : entry.in === "query" && entry.wire ? (new URLSearchParams(request.query).get(entry.wire) ?? "") : entry.in === "cookie" ? header("cookie") : entry.wire ? header(entry.wire) : "";
      const plain = entry.kind === "basic" ? (() => { try { return Buffer.from(text.replace(/^Basic\s+/i, ""), "base64").toString("utf8"); } catch { return ""; } })() : text;
      return /bench-canary-\d+/.exec(plain)?.[0];
    };
    const candidates = schemes?.some((entry) => entry.required) ? schemes.filter((entry) => entry.required) : schemes?.slice(0, 1) ?? [];
    const scheme = candidates[0];
    if (scheme) {
      const worker = await ctx.worker("ts");
      const sent = await worker.call(role.opKey, role.args, "call", { script: ok });
      const request = sent.wire[0]?.request;
      const value = (name: string) => request?.headers.find(([key]) => key === name.toLowerCase())?.[1] ?? "";
      const placed = (entry: NonNullable<typeof scheme>): boolean => {
        if (!request) return false;
        if (entry.kind === "bearer") return /^Bearer bench-canary/.test(value("authorization"));
        if (entry.kind === "basic") return /^Basic /.test(value("authorization"));
        if (entry.in === "query" && entry.wire) return new URLSearchParams(request.query).get(entry.wire)?.startsWith("bench-canary") ?? false;
        if (entry.in === "cookie" && entry.wire) return value("cookie").includes(`${entry.wire}=bench-canary`);
        return entry.wire ? value(entry.wire).startsWith("bench-canary") : false;
      };
      const hit = request ? candidates.find(placed) : undefined;
      if (request) placement = Boolean(hit);
      const firstCanary = hit ? canaryIn(request, hit) : undefined;
      if (hit && firstCanary) carried.set(hit.name, firstCanary);
      evidence.push({ kind: "wire", summary: `the operation accepts ${candidates.map((entry) => `${entry.name} (${entry.kind}${entry.in ? ` in ${entry.in}` : ""})`).join(" or ")}: ${hit ? `the credential is where ${hit.name} puts it` : "the credential is where none of them puts it"}` });
      // Every other declared scheme: a bound operation that requires it is called with the subject's
      // configured credentials, and a credential must land where that scheme puts it. A scheme no
      // operation of the spec requires has nothing to exercise. One that no bound operation requires, or
      // whose credential the subject's configuration does not carry, is not measured (unknown, not partial).
      const model = ctx.spec()!;
      for (const other of schemes!.filter((entry) => !candidates.includes(entry))) {
        if (!model.operations.some((op) => requiredSchemes(model, op.key).includes(other.name))) {
          evidence.push({ kind: "text", summary: `${other.name}: declared, required by no operation of the spec` });
          continue;
        }
        const bound = roleRequiring(ctx, model, other.name);
        if (!bound || !tsBinding(ctx.subject, bound.opKey)) {
          unmeasured.push(`${other.name} (no bound operation requires it)`);
          continue;
        }
        const call = await worker.call(bound.opKey, bound.args, "call", { script: { steps: [{ match: bound.match, respond: [bound.ok()] }] } });
        const sentRequest = call.wire[0]?.request;
        const header = (name: string) => sentRequest?.headers.find(([key]) => key === name.toLowerCase())?.[1] ?? "";
        const there = Boolean(sentRequest) && (other.kind === "bearer" ? /^Bearer bench-canary/.test(header("authorization")) : other.kind === "basic" ? /^Basic /.test(header("authorization")) : other.in === "query" && other.wire ? (new URLSearchParams(sentRequest!.query).get(other.wire)?.startsWith("bench-canary") ?? false) : other.in === "cookie" && other.wire ? header("cookie").includes(`${other.wire}=bench-canary`) : other.wire ? header(other.wire).startsWith("bench-canary") : false);
        evidence.push({ kind: "wire", summary: `${other.name} (${other.kind}${other.in ? ` in ${other.in}` : ""}) on ${bound.opKey}: ${there ? "a configured credential is where the scheme puts it" : sentRequest ? "no configured credential is where the scheme puts it" : "the call sent no request"}` });
        const own = there ? canaryIn(sentRequest, other) : undefined;
        const holder = own ? [...carried].find(([, value]) => value === own)?.[0] : undefined;
        if (there && own && !holder) {
          carried.set(other.name, own);
          exercised.push(other.name);
        } else if (there && holder) {
          // The credential is placed where this scheme puts it, but it is another scheme's.
          const spare = [...configured].some((value) => ![...carried.values()].includes(value));
          evidence.push({ kind: "wire", summary: `${other.name} on ${bound.opKey} carried ${own}, the credential ${holder} carried${spare ? "; a distinct credential was configured for it" : "; the configuration has no other credential"}` });
          if (spare) misplaced.push(`${other.name} sends the ${holder} credential, not its own`);
          else unmeasured.push(`${other.name} (only one credential is configured, so its own option could not be told apart)`);
        } else if (there) exercised.push(other.name);
        else unmeasured.push(`${other.name} (${bound.opKey} carried no configured credential where the scheme puts it; the subject's configuration names no option for it)`);
      }
    }

    // A function credential is called again for every call and every attempt.
    let rotation: { form: string; calls: boolean; attempts: boolean } | undefined;
    const token = (exchange: { request: { headers: Array<[string, string]>; query: string } }) => /bench-rotate-\d+/.exec(JSON.stringify(exchange.request.headers) + exchange.request.query)?.[0];
    for (const form of CALLABLE_FORMS) {
      const worker = await tsWorker(ctx, { probes: { "probe:call": { binding } }, construct: { clientExport: pkg.clientExport, optionName: form.option, shape: form.shape, kind: scheme?.kind ?? "bearer", tokenPrefix: "bench-rotate-" } }, { credentials: {} }).catch(() => undefined);
      if (!worker) continue;
      const one = await tsProbe(worker, "probe:call", role.args, { script: ok });
      const two = await tsProbe(worker, "probe:call", role.args, { script: ok });
      const tokens = [...one.wire, ...two.wire].map(token);
      if (!tokens[0]) continue;
      const retried = await tsProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 0 }), role.ok()] }] }, options: { maxRetries: 1 } });
      const attempts = retried.wire.map(token);
      rotation = { form: `${form.option}: () => ${form.shape === "str" ? "string" : "credential object"}`, calls: Boolean(tokens[1]) && tokens[0] !== tokens[1], attempts: attempts.length >= 2 && attempts[0] !== attempts[1] };
      evidence.push({ kind: "wire", summary: `${rotation.form}: calls sent ${JSON.stringify(tokens)}, a retried call sent ${JSON.stringify(attempts)}` });
      break;
    }
    if (placement === false) return ctx.fail("the credential does not reach the wire where the declared scheme puts it", evidence);
    if (!rotation) return ctx.fail(`no credential option takes a function (tried ${[...new Set(CALLABLE_FORMS.map((form) => form.option))].join(", ")})`, evidence);
    if (!rotation.calls) return ctx.fail(`${rotation.form} is accepted but called only once, so the credential cannot refresh`, evidence);
    const gaps: string[] = [];
    if (!rotation.attempts) gaps.push("a retry reuses the first attempt's credential");
    if (placement === undefined) gaps.push(schemes ? "the scheme placement could not be read (the call sent no request)" : "the scheme placement could not be read (no spec is pinned for this subject)");
    gaps.push(...misplaced);
    if (gaps.length) return ctx.partial(`${rotation.form} refreshes per call; ${gaps.join("; ")}`, evidence);
    if (unmeasured.length) return ctx.unknown(`${rotation.form} refreshes per call and per attempt and the called operation's scheme is placed as the spec says; not measured: ${unmeasured.join("; ")}`, evidence);
    return ctx.pass(`${exercised.length ? `all ${candidates.length + exercised.length} declared schemes that operations require are placed as the spec says (${[...candidates.map((entry) => entry.name), ...exercised].join(", ")})` : "the declared scheme is placed as the spec says"} and ${rotation.form} is called per call and per attempt`, evidence);
  },
  redFixtures: [
    {
      id: "provider-called-once",
      describe: "a function credential is resolved once and cached forever",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/auth.mjs", 'value = typeof source.value === "function" ? await source.value() : source.value;', 'value = typeof source.value === "function" ? await (source.benchCachedCredential ??= source.value()) : source.value;', "resolve a function credential once"));
      },
    },
  ],
});

/** Whether the spec declares webhooks (OpenAPI 3.1 webhooks or x-webhooks); undefined with no spec. */
function declaresWebhooks(model: SpecModel | undefined): boolean | undefined {
  return model ? specWebhookEvents(model).length > 0 : undefined;
}

/** Every module of the TS package that may hold a verifier: the entry and any subpath export named like webhooks. */
function verifierModules(entry: string): string[] {
  const out = [entry];
  const dir = packageRootOf(entry);
  if (!dir) return out;
  const pkgPath = join(dir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { exports?: Record<string, unknown> };
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    if (!/webhook/i.test(key)) continue;
    const target = typeof value === "string" ? value : ((value as Record<string, unknown>).import as string | { default?: string } | undefined) ?? (value as Record<string, unknown>).default;
    const file = typeof target === "string" ? target : typeof target === "object" && target ? (target as { default?: string }).default : undefined;
    if (file) out.push(join(dir, file));
  }
  return out;
}

function webhookAdapter(scratch: string, modules: string[], deliveries: unknown): string {
  const path = join(scratch, "webhook-adapter.mjs");
  writeFileSync(
    path,
    `// bench ts-sdk/A3 webhook probe
const MODULES = ${JSON.stringify(modules)};
const DELIVERIES = ${JSON.stringify(deliveries)};
const NAME = /verif|unwrap|constructevent|construct_event|parsewebhook|webhook/i;
function verifiers(mod, client) {
  const out = [];
  for (const [name, value] of Object.entries(mod)) if (typeof value === "function" && NAME.test(name) && !/^[A-Z]/.test(name)) out.push([name, value, undefined]);
  const hook = client && client.webhooks;
  if (hook) for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(hook) ?? {})) if (name !== "constructor" && typeof hook[name] === "function" && NAME.test(name)) out.push(["client.webhooks." + name, hook[name], hook]);
  return out;
}
const SHAPES = [
  (fn, self, delivery) => fn.call(self, delivery.body, delivery.headers, delivery.secret),
  (fn, self, delivery) => fn.call(self, { payload: delivery.body, body: delivery.body, headers: delivery.headers, secret: delivery.secret }),
  (fn, self, delivery) => fn.call(self, delivery.body, delivery.secret, delivery.headers),
];
// One call shape: whether the delivery was accepted, and the error class it was rejected with.
async function tryShape(fn, self, delivery, index) {
  try { const value = await SHAPES[index](fn, self, delivery); return { ok: true, shape: index, value: value === undefined ? null : typeof value }; }
  catch (error) { return { ok: false, shape: index, errors: [{ name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 160) }] }; }
}
// The valid delivery picks the call shape (the first that accepts it); every other delivery is tried in that
// shape, so a rejection's class is the verifier's own answer and not a wrong-arguments error.
async function deliveriesThrough(fn, self) {
  const results = {};
  let shape = -1;
  for (let index = 0; index < SHAPES.length && shape < 0; index += 1) {
    const valid = await tryShape(fn, self, DELIVERIES.valid, index);
    if (valid.ok) { shape = index; results.valid = valid; }
  }
  if (shape < 0) { results.valid = await tryShape(fn, self, DELIVERIES.valid, 0); shape = 0; }
  for (const [label, delivery] of Object.entries(DELIVERIES)) if (label !== "valid") results[label] = await tryShape(fn, self, delivery, shape);
  return results;
}
export async function invoke(ctx) {
  const found = [];
  for (const file of MODULES) {
    let mod;
    try { mod = await import(new URL("file://" + file).href); } catch { continue; }
    for (const entry of verifiers(mod, ctx.client)) found.push(entry);
  }
  const report = { verifiers: found.map(([name]) => name), results: {} };
  for (const [name, fn, self] of found) report.results[name] = await deliveriesThrough(fn, self);
  return report;
}
`,
  );
  return path;
}

/** Standard Webhooks deliveries (webhook-* and svix-* headers): valid, tampered, stale and unsigned. */
function deliveries(): Record<string, { body: string; headers: Record<string, string>; secret: string }> {
  const raw = randomBytes(24);
  const secret = `whsec_${raw.toString("base64")}`;
  const sign = (id: string, ts: number, body: string) => `v1,${createHmac("sha256", raw).update(`${id}.${ts}.${body}`).digest("base64")}`;
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type: "bench.event", created_at: new Date().toISOString(), data: { id: "evt_1" } });
  const headers = (id: string, ts: number, signature: string) => ({ "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": signature, "svix-id": id, "svix-timestamp": String(ts), "svix-signature": signature });
  return {
    valid: { body, headers: headers("msg_1", now, sign("msg_1", now, body)), secret },
    tampered: { body: body.replace("evt_1", "evt_2"), headers: headers("msg_1", now, sign("msg_1", now, body)), secret },
    stale: { body, headers: headers("msg_2", now - 3_600, sign("msg_2", now - 3_600, body)), secret },
    unsigned: { body, headers: {}, secret },
  };
}

// v2: whether the API sends webhooks is the spec bench reads (ctx.spec()), not an openapi file in the
// subject's root: an exemplar with a pinned spec was unknown although the spec answers it. The tampered,
// stale and unsigned deliveries go through the call shape that accepted the valid one, so a rejection's
// error class is the verifier's own (v1 kept the last shape's error, a wrong-arguments error).
export const a3 = defineCriterion({
  id: "ts-sdk/A3",
  area: "ts-sdk",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("src/Webhooks.ts", 152, "constructEvent and constructEventAsync with DEFAULT_TOLERANCE: 300"),
    ref.openai("README.md", 298, "webhook verification"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const declared = declaresWebhooks(ctx.spec());
    if (declared === false) return { na: "the API declares no webhooks" };
    return tsPackage(ctx.subject) ? true : { na: "the manifest names no TypeScript entry" };
  },
  async run(ctx) {
    if (declaresWebhooks(ctx.spec()) === undefined) return ctx.unknown("no spec is pinned for this subject, so whether the API sends webhooks is not known");
    const pkg = tsPackage(ctx.subject)!;
    const adapter = webhookAdapter(ctx.scratch, verifierModules(pkg.entry), deliveries());
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:webhooks": { kind: "adapter" } as OpBinding } });
    const result = await worker.call("probe:webhooks", { path: {}, query: {}, headers: {}, cookies: {} }, "call");
    if (result.outcome.kind !== "value") return ctx.unknown(`the webhook probe failed: ${result.outcome.error.message}`);
    const report = result.outcome.value as { verifiers: string[]; results: Record<string, Record<string, { ok: boolean; errors?: Array<{ name: string }> }>> };
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `verifier functions: ${report.verifiers.join(", ") || "none"}` }];
    if (report.verifiers.length === 0) return ctx.fail("the API sends webhooks but the SDK ships no verifier", evidence);
    for (const [name, results] of Object.entries(report.results)) {
      evidence.push({ kind: "result", summary: `${name}: ${Object.entries(results).map(([label, outcome]) => `${label} ${outcome.ok ? "accepted" : `rejected (${outcome.errors?.at(-1)?.name})`}`).join(", ")}` });
      if (!results.valid?.ok) continue;
      const accepted = ["tampered", "stale", "unsigned"].filter((label) => results[label]?.ok);
      if (accepted.length) return ctx.fail(`${name} accepts ${accepted.join(", ")} deliveries`, evidence);
      const untyped = ["tampered", "stale", "unsigned"].filter((label) => ["Error", "TypeError", "SyntaxError"].includes(results[label]?.errors?.at(-1)?.name ?? ""));
      if (untyped.length) return ctx.partial(`${name} accepts a valid delivery and rejects the rest, but with an untyped error for ${untyped.join(", ")}`, evidence);
      return ctx.pass(`${name} accepts a valid delivery and rejects tampered, stale and unsigned ones with a typed error (the edge-runtime variant is not checked)`, evidence);
    }
    return ctx.unknown("a verifier exists but accepts no Standard Webhooks delivery bench can sign; its scheme was not exercised", evidence);
  },
  redFixtures: [
    {
      id: "no-verifier",
      describe: "the webhooks module exports no verifier",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(
          base,
          writeFile("dist/webhooks.mjs", "export {};\n// bench red fixture: no verifier\n", "no verifier in the webhooks module"),
          replaceInFile("dist/sdk/index.mjs", "verifyWebhook, WebhookVerificationError, ", "", "no verifier re-exported from the package entry"),
        );
      },
    },
  ],
});

const SECRET = "bench-secret-a4-9d2e";

export const a4 = defineCriterion({
  id: "ts-sdk/A4",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/internal/utils/path.ts", 14, "path template tag encodes and rejects . and .. segments"),
    ref.octokitError("src/index.ts", 48, "redacts authorization, client_secret, access_token"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const get = ctx.role("get");
    if (!get || Object.keys(get.args.path).length === 0) return { na: "the API has no get operation with a path parameter" };
    return true;
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const binding = tsBinding(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${get.opKey}`);
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const param = Object.keys(get.args.path)[0]!;
    const pattern = new RegExp(get.match.pathPattern ?? ".*");
    const worker = await ctx.worker("ts");

    // 1. A dot segment never reaches another route.
    for (const value of ["..", ".", "%2e%2e"]) {
      const result = await worker.call(get.opKey, { ...get.args, path: { ...get.args.path, [param]: value } }, "call", { script: { steps: [], fallback: get.ok() } });
      const moved = result.wire.filter((exchange) => !pattern.test(exchange.request.path));
      evidence.push({ kind: "wire", summary: `${param}=${JSON.stringify(value)}: ${result.wire.length ? result.wire.map(describeRequest).join(" | ") : "nothing sent"}${result.outcome.kind === "error" ? `, ${result.outcome.error.className}` : ""}` });
      if (moved.length) failures.push(`${param}=${JSON.stringify(value)} sent ${describeRequest(moved[0]!)}, another route`);
    }

    // 2. The credential stays out of an error and the client's request and response state.
    const names = Object.keys((ctx as OwnedRunContext).loadSpec("ts").credentials ?? {});
    const probeWorker = await tsWorker(ctx, { probes: { "probe:state": { binding, state: true } } }, { credentials: Object.fromEntries((names.length ? names : ["apiKey"]).map((name) => [name, SECRET])) });
    const failed = await tsProbe(probeWorker, "probe:state", get.args, { script: { steps: [{ match: get.match, respond: [get.error(404, { requestId: "req_a4" })] }] }, options: { maxRetries: 0 } });
    const leak = [failed.report?.message, failed.report?.errorJson].some((text) => text?.includes(SECRET)) ? "the error" : failed.report?.state?.includes(SECRET) ? "the client's request and response state" : undefined;
    evidence.push({ kind: "result", summary: `404 with the credential set: ${failed.report?.name ?? failed.failure}; secret ${leak ? `in ${leak}` : "in neither the error nor the debug state"}` });
    if (!failed.report) return ctx.unknown(`the probe did not run: ${failed.failure}`, evidence);
    if (leak) failures.push(`the credential shows in ${leak}`);

    // 3. A redirect to another origin never carries the credential.
    const other = await startRecordingServer();
    try {
      other.load({ steps: [], fallback: get.ok() });
      await tsProbe(probeWorker, "probe:state", get.args, { script: { steps: [{ match: get.match, respond: [{ status: 302, headers: { location: `${other.url}/bench-redirected` } }] }] }, options: { maxRetries: 0 } });
      const crossed = other.exchanges();
      const sent = crossed.some((exchange) => wireCarries(exchange, SECRET));
      evidence.push({ kind: "wire", summary: `302 to another origin: ${crossed.length} requests there, credential ${sent ? "sent" : "not sent"}` });
      if (sent) failures.push("the credential followed a redirect to another origin");
    } finally {
      await other.close();
    }
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    return ctx.pass("dot segments never reach another route, the credential stays out of errors and debug state, and it never crosses origins", evidence);
  },
  redFixtures: [
    {
      id: "dot-segment-allowed",
      describe: "the dot-segment guard is gone, so .. climbs out of the route",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/request.mjs", 'if (plain === "" || plain === "." || plain === "..")', "if (false)", "no dot-segment guard"));
      },
    },
  ],
});
