// docs/A2 (owner PR 9, security): if the API sends webhooks, the kit ships a signature verifier and a
// test signer, with raw-body guidance. Test column: sign a payload, verify it, flip one byte, expect a
// typed verification error.
//
// How it reads the subject, blind to who made it:
// - "the API sends webhooks" is the spec, read by bench: OpenAPI 3.1 webhooks or x-webhooks (v2; v1
//   read the subject's ir.json). No spec pinned: unknown. The signature scheme is not part of OpenAPI:
//   it is a hint from the subject's model (its webhooks.signature) used only to sign a delivery; a
//   test signer the SDK ships is used when there is no hint; with neither, bench signs the way the
//   public Standard Webhooks spec does (webhook-id, webhook-timestamp, webhook-signature: "v1," and
//   the base64 HMAC-SHA256 of "id.timestamp.body" under a whsec_ secret). A verifier that accepts none
//   of these was not exercised: unknown, never red.
// - The TypeScript verifier is found in two places (v3; v2 knew only the first, so an SDK whose
//   verifier is a method of its client had "no verifier"):
//   1. a module the package exports under a subpath that names webhooks; its exported functions are
//      listed by importing it;
//   2. a member of the constructed client whose name names webhooks; its methods are listed from the
//      live object, through the same host every other row calls the SDK with.
//   A verifier is a function named verify*, construct* or unwrap*; a test signer is sign* or
//   generate*(Test|Header|Signature)*; a typed error is a class whose name ends in Error and names
//   verification, signature or webhook.
// - The Python verifier is a module under the import package whose file name names webhooks, with a
//   def of the same name shapes (read as text; SEC-12 runs the Python verifier). It is asked for only
//   when the subject ships a Python SDK (v3).
// - The behavior check signs as above, then verifies and tampers one byte.
// - Raw-body guidance is a doc that names webhooks and tells the reader to pass the body as it came:
//   "raw body", "raw bytes", "raw JSON string", "do not parse it first" (v3 added the last two).
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, replaceInFile, replaceInFiles } from "../../core/mutation.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { readIr } from "../../core/roles.js";
import type { SpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { tryWorker } from "./probe.js";
import { ref } from "./refs.js";
import { packageOf, tsPackage } from "./support.js";

const WEBHOOK_SPEC = "file:bench/criteria/security/data/webhooks.yaml";
const PROJECT = "bench/criteria/security/data/webhooks-project.yaml";
const SECRET = "bench_docs_a2_secret";
const RAW_BODY = /\braw (request )?body\b|\braw bytes\b|\bexact bytes\b|\bunparsed\b|re-?serializ|\bbytes that were signed\b|\braw (json )?(string|payload|text)\b|\b(do not|don't|never) parse (it|the body|the payload)\b/i;

interface Signature {
  algorithm?: string;
  header?: string;
  timestampHeader?: string;
  prefix?: string;
  signedPayload?: string;
}
interface Webhooks {
  events?: unknown[];
  signature?: Signature;
}

/** Webhook events the spec declares (OpenAPI 3.1 webhooks, or x-webhooks). */
function specEvents(model: SpecModel): string[] {
  const root = model.root as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ["webhooks", "x-webhooks"]) {
    const value = root[key];
    if (value && typeof value === "object" && !Array.isArray(value)) out.push(...Object.keys(value));
  }
  return out;
}

/** The webhooks the spec declares, with the signature scheme hint from the subject's model. */
function webhooksOf(ctx: { spec(): SpecModel | undefined; subject: { root: string } }): Webhooks | undefined {
  const model = ctx.spec();
  if (!model) return undefined;
  const ir = readIr(ctx.subject.root) as unknown as { webhooks?: Webhooks } | undefined;
  return { events: specEvents(model), ...(ir?.webhooks?.signature ? { signature: ir.webhooks.signature } : {}) };
}

/** Module files a TypeScript package (any of the given package roots) exports under a subpath that names webhooks. */
function tsWebhookModules(roots: readonly string[]): string[] {
  const out: string[] = [];
  for (const root of new Set(roots)) {
    const path = join(root, "package.json");
    if (!existsSync(path)) continue;
    const pkg = JSON.parse(readFileSync(path, "utf8")) as { exports?: Record<string, unknown> };
    if (!pkg.exports || typeof pkg.exports !== "object") continue;
    for (const [key, value] of Object.entries(pkg.exports)) {
      if (!/webhook/i.test(key)) continue;
      const target = typeof value === "string" ? value : value && typeof value === "object" ? ((value as Record<string, unknown>).import ?? (value as Record<string, unknown>).default ?? (value as Record<string, unknown>).require) : undefined;
      if (typeof target === "string" && existsSync(join(root, target)) && !out.includes(join(root, target))) out.push(join(root, target));
    }
  }
  return out;
}

/** Python modules under src/<pkg>/ (or <pkg>/) whose file name names webhooks. */
function pyWebhookModules(root: string): string[] {
  const out: string[] = [];
  for (const base of [join(root, "src"), root]) {
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const pkg = join(base, name);
      if (!existsSync(join(pkg, "__init__.py"))) continue;
      for (const file of readdirSync(pkg)) if (/webhook/i.test(file) && file.endsWith(".py")) out.push(join(pkg, file));
    }
  }
  return out;
}

interface TsReport {
  functions: string[];
  classes: string[];
  verifier?: string;
  signer?: string;
  good?: "accepted" | "rejected";
  goodError?: string;
  tampered?: "accepted" | "rejected";
  tamperedError?: string;
  typedError?: boolean;
  signerDriven?: boolean;
  /** How the accepted delivery was signed: the declared scheme, the SDK's test signer, or Standard Webhooks. */
  scheme?: "declared" | "signer" | "standard-webhooks";
  /** The verifier's answer to a Standard Webhooks delivery when that was the only way to sign and it was refused. */
  standardError?: string;
  /** Where the functions were found: a webhooks module, or a member of the client. */
  where?: string;
  error?: string;
}

interface ProbeInput {
  body: string;
  tampered: string;
  /** Headers signed with the scheme the subject's model declares, when it declares one bench can compute. */
  headers?: Record<string, string>;
  secret: string;
  now: number;
  /** A Standard Webhooks delivery of the same body, with its own secret. */
  standard: { headers: Record<string, string>; secret: string };
}

/**
 * The probe both readers share (plain JavaScript, written into a driver file). `fns` is a list of
 * [name, function, this]; `classes` maps a name to a class. It names the verifier and the signer,
 * signs (declared scheme, else the SDK's signer, else Standard Webhooks), verifies, then tampers.
 */
const PROBE = String.raw`async function benchWebhookProbe(fns, classes, input) {
  const out = { functions: fns.map(([name]) => name), classes: Object.keys(classes) };
  const leaf = (name) => name.split(".").pop();
  const verifier = fns.find(([name]) => /^(verify|construct|unwrap)/i.test(leaf(name)));
  const signer = fns.find(([name]) => /^(sign|generate\w*(test|header|signature))/i.test(leaf(name)));
  out.verifier = verifier && verifier[0]; out.signer = signer && signer[0];
  const typed = out.classes.filter((name) => /error$/i.test(name) && /(verif|signature|webhook)/i.test(name));
  const call = (entry, ...args) => entry[1].call(entry[2], ...args);
  const shapes = (body, headers, secret) => [() => call(verifier, body, headers, { secret, nowSeconds: input.now }), () => call(verifier, body, headers, secret)];
  let headers = input.headers;
  let secret = input.secret;
  let scheme = headers ? "declared" : undefined;
  if (!headers && signer) {
    for (const attempt of [() => call(signer, input.body, { secret: input.secret, timestamp: input.now }), () => call(signer, input.body, input.secret)]) {
      try { const signed = await attempt(); if (signed && typeof signed === "object") { headers = signed; out.signerDriven = true; scheme = "signer"; break; } } catch {}
    }
  }
  const accept = async (hdrs, sec) => {
    let last;
    for (const candidate of [0, 1]) {
      try { await shapes(input.body, hdrs, sec)[candidate](); return { shape: candidate }; } catch (error) { last = String(error && error.message || error).slice(0, 160); }
    }
    return { error: last };
  };
  let shape;
  if (verifier && headers) {
    const result = await accept(headers, secret);
    if (result.shape !== undefined) { shape = result.shape; out.good = "accepted"; } else { out.good = "rejected"; out.goodError = result.error; }
  } else if (verifier && input.standard) {
    const result = await accept(input.standard.headers, input.standard.secret);
    if (result.shape !== undefined) { shape = result.shape; out.good = "accepted"; headers = input.standard.headers; secret = input.standard.secret; scheme = "standard-webhooks"; }
    else out.standardError = result.error;
  }
  if (shape !== undefined) {
    out.scheme = scheme;
    try { await shapes(input.tampered, headers, secret)[shape](); out.tampered = "accepted"; }
    catch (error) {
      out.tampered = "rejected";
      const name = error && error.constructor && error.constructor.name;
      out.tamperedError = String(name || typeof error);
      out.typedError = typed.some((cls) => error instanceof classes[cls]) || (Boolean(name) && !["Error", "TypeError", "SyntaxError", "RangeError"].includes(name) && /(verif|signature|webhook)/i.test(name));
    }
  }
  return out;
}
`;

function tsDriver(modulePath: string, input: ProbeInput): string {
  return `// bench docs/A2: list the webhook module's exports, then verify a good and a tampered delivery.
${PROBE}
let out = { functions: [], classes: [] };
try {
  const mod = await import(${JSON.stringify(pathToFileURL(modulePath).href)});
  const fns = [];
  const classes = {};
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value !== "function") continue;
    if (/^class\\s/.test(Function.prototype.toString.call(value))) classes[name] = value; else fns.push([name, value, undefined]);
  }
  out = await benchWebhookProbe(fns, classes, ${JSON.stringify(input)});
} catch (error) { out.error = String(error && error.message || error).slice(0, 200); }
process.stdout.write(JSON.stringify(out) + "\\n");
`;
}

/**
 * The adapter the host loads to read the live client: the methods of every member whose name names
 * webhooks (own and inherited, the constructor left out), probed like a module's exports.
 */
function clientAdapter(input: ProbeInput): string {
  return `// bench docs/A2 probe adapter (bench/criteria/docs/webhooks.ts): a verifier that is a method of the client.
${PROBE}
function methodsOf(owner, label) {
  const out = [];
  const seen = new Set();
  for (let proto = owner; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === "constructor" || name.startsWith("_") || seen.has(name)) continue;
      seen.add(name);
      let value;
      try { value = owner[name]; } catch { continue; }
      if (typeof value === "function") out.push([label + "." + name, value, owner]);
    }
  }
  return out;
}
export async function invoke(ctx) {
  const client = ctx.client;
  const fns = [];
  const keys = new Set();
  for (let proto = client; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) for (const name of Object.getOwnPropertyNames(proto)) keys.add(name);
  for (const key of keys) {
    if (!/webhook/i.test(key)) continue;
    let member;
    try { member = client[key]; } catch { continue; }
    if (member && typeof member === "object") fns.push(...methodsOf(member, "client." + key));
  }
  if (!fns.length) return { functions: [], classes: [] };
  return benchWebhookProbe(fns, {}, ${JSON.stringify(input)});
}
`;
}

/** A Standard Webhooks delivery of a body (standardwebhooks.com): the three webhook-* headers and a whsec_ secret. */
function signStandard(body: string, now: number): { headers: Record<string, string>; secret: string } {
  const raw = randomBytes(24);
  const id = "msg_bench_docs_a2";
  const signature = createHmac("sha256", raw).update(`${id}.${now}.${body}`, "utf8").digest("base64");
  return { headers: { "webhook-id": id, "webhook-timestamp": String(now), "webhook-signature": `v1,${signature}` }, secret: `whsec_${raw.toString("base64")}` };
}

/** Headers for a body signed with the declared scheme, when bench can compute it (HMAC-SHA256 only). */
function signDeclared(signature: Signature | undefined, body: string, now: number): Record<string, string> | undefined {
  if (!signature?.header || !/hmac-?sha256/i.test(signature.algorithm ?? "")) return undefined;
  const payload = (signature.signedPayload ?? "{body}").replaceAll("{timestamp}", String(now)).replaceAll("{body}", body);
  const digest = createHmac("sha256", SECRET).update(payload, "utf8").digest("hex");
  return { [signature.header.toLowerCase()]: `${signature.prefix ?? ""}${digest}`, ...(signature.timestampHeader ? { [signature.timestampHeader.toLowerCase()]: String(now) } : {}) };
}

/** Markdown the kit ships for a reader (README, root docs, reference pages). */
function rawBodyGuidance(root: string): string | undefined {
  for (const file of listFiles(root).filter((path) => /\.md$/i.test(path) && !path.includes("node_modules") && !path.startsWith("dist/"))) {
    const text = readFileSync(join(root, file), "utf8");
    if (/webhook/i.test(text) && RAW_BODY.test(text)) return file;
  }
  return undefined;
}

export const a2 = defineCriterion({
  id: "docs/A2",
  area: "docs",
  version: 3,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", 413, "constructEvent verifies a raw body; generateTestHeaderString signs a test payload")],
  applies(ctx) {
    const webhooks = webhooksOf(ctx);
    if (!webhooks) return true;
    return webhooks.events?.length ? true : { na: "the spec declares no webhooks" };
  },
  async run(ctx) {
    const webhooks = webhooksOf(ctx);
    if (!webhooks) return ctx.unknown("no spec is pinned for this subject, so bench cannot tell whether the API sends webhooks");
    const events = webhooks.events?.length ?? 0;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `the spec declares ${events} webhook event(s)${webhooks.signature ? `; the subject's model names a ${webhooks.signature.algorithm ?? "?"} signature scheme` : "; the subject's model names no signature scheme"}` }];
    const now = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id: "evt_bench_1", type: "bench.event", data: { n: 1 } });
    const tampered = body.replace('"n":1', '"n":2');
    const declared = signDeclared(webhooks.signature, body, now);

    const input: ProbeInput = { body, tampered, ...(declared ? { headers: declared } : {}), secret: SECRET, now, standard: signStandard(body, now) };
    const wantTs = ctx.has("ts");
    const wantPython = ctx.has("python");
    const entry = tsPackage(ctx.subject)?.entry;
    const tsModules = wantTs ? tsWebhookModules([ctx.subject.root, ...(entry ? [packageOf(entry)?.dir ?? ctx.subject.root] : [])]) : [];
    let ts: TsReport | undefined;
    for (const modulePath of tsModules) {
      const driver = join(ctx.scratch, "a2-ts.mjs");
      writeFileSync(driver, tsDriver(modulePath, input));
      const run = await runProcess(process.execPath, [driver], { cwd: ctx.scratch, timeoutMs: 60_000 });
      try {
        const report = JSON.parse(run.stdout.trim().split("\n").pop() ?? "") as TsReport;
        report.where = "webhook module";
        if (report.verifier || !ts) ts = report;
        if (report.verifier) break;
      } catch {
        evidence.push({ kind: "exit", summary: `TypeScript driver exit ${run.exit}: ${run.stderr.trim().split("\n").pop()?.slice(0, 160) ?? ""}` });
      }
    }
    // No verifier in a webhooks module: read the live client (a verifier that is a method of a client member).
    if (wantTs && !ts?.verifier && entry) {
      const adapter = join(ctx.scratch, "a2-client-adapter.mjs");
      writeFileSync(adapter, clientAdapter(input));
      const worker = await tryWorker(ctx, "ts", { adapter, bindings: { "probe:webhooks": { kind: "adapter" } as OpBinding } });
      if ("error" in worker) evidence.push({ kind: "result", summary: `TypeScript client: the host did not start (${worker.error})` });
      else {
        const result = await worker.call("probe:webhooks", { path: {}, query: {}, headers: {}, cookies: {} }, "call");
        if (result.outcome.kind === "value" && result.outcome.value && typeof result.outcome.value === "object") {
          const report = result.outcome.value as TsReport;
          report.where = "client member";
          if (report.verifier || !ts) ts = report;
        } else if (result.outcome.kind === "error") evidence.push({ kind: "result", summary: `TypeScript client probe failed: ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 160)}` });
      }
    }
    if (ts) evidence.push({ kind: "result", summary: `TypeScript ${ts.where ?? "webhook module"}: functions ${ts.functions.join(", ") || "none"}; classes ${ts.classes.join(", ") || "none"}${ts.good ? `; good delivery ${ts.good}${ts.scheme ? ` (signed by ${ts.scheme})` : ""}` : ""}${ts.tampered ? `; one byte flipped ${ts.tampered}${ts.tamperedError ? ` (${ts.tamperedError})` : ""}` : ""}${ts.standardError ? `; a Standard Webhooks delivery was refused (${ts.standardError})` : ""}${ts.error ? `; import error ${ts.error}` : ""}` });

    const pyModules = wantPython ? pyWebhookModules(ctx.subject.root) : [];
    const pyText = pyModules.map((path) => readFileSync(path, "utf8")).join("\n");
    const pyVerifier = /^def (verify|construct|unwrap)\w*\(/m.exec(pyText)?.[0];
    const pySigner = /^def (sign|generate_\w*(test|header|signature))\w*\(/m.exec(pyText)?.[0];
    if (wantPython) evidence.push({ kind: "file", summary: `Python webhook modules: ${pyModules.length}; verifier ${pyVerifier ? pyVerifier.slice(4, -1) : "none"}; test signer ${pySigner ? pySigner.slice(4, -1) : "none"}` });

    if (!ts?.verifier && !pyVerifier) return ctx.fail(`the spec declares ${events} webhook event(s) and no SDK ships a signature verifier`, evidence);

    const broken: string[] = [];
    const parts: string[] = [];
    let measured = false;
    if (ts?.verifier) {
      if (ts.good === "rejected") broken.push(`the TypeScript ${ts.verifier} rejects a correctly signed delivery (${ts.goodError ?? "?"})`);
      if (ts.good === "accepted") {
        measured = true;
        if (ts.tampered === "accepted") broken.push(`the TypeScript ${ts.verifier} accepts a delivery with one byte of the body changed`);
        else if (!ts.typedError) broken.push(`the TypeScript ${ts.verifier} rejects a tampered delivery with an untyped error (${ts.tamperedError ?? "?"})`);
      }
    } else if (wantTs) parts.push("the TypeScript SDK ships no verifier");
    if (wantPython && !pyVerifier) parts.push("the Python SDK ships no verifier");
    if (!ts?.signer && !pySigner) parts.push("no SDK ships a test signer");
    else if (ts?.signer && !declared && !ts.signerDriven) parts.push(`the TypeScript test signer ${ts.signer} could not be driven`);
    const guidance = rawBodyGuidance(ctx.subject.root);
    if (guidance) evidence.push({ kind: "file", summary: `raw-body guidance in ${guidance}` });
    else parts.push("no doc tells the reader to verify the raw request body");
    if (broken.length) return ctx.fail(broken.join("; "), evidence);
    if (!measured) return ctx.unknown(`a verifier ships, but bench could not sign a delivery for it (no declared HMAC scheme, no drivable test signer, and it accepts no Standard Webhooks delivery)${parts.length ? `; also: ${parts.join("; ")}` : ""}`, evidence);
    if (parts.length) return ctx.partial(`the TypeScript verifier accepts a signed delivery and rejects a one-byte change with a typed error; ${parts.join("; ")}`, evidence);
    return ctx.pass("a verifier and a test signer ship, a signed delivery verifies, a one-byte change raises a typed error, and the docs say to pass the raw body", evidence);
  },
  redFixtures: [
    {
      id: "tamper-accepted",
      describe: "the TypeScript verifier never compares the signature, so a changed body verifies",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: WEBHOOK_SPEC, flags: ["--config", join(repoRoot(), PROJECT)] });
        return fx.mutate(base, replaceInFile("dist/webhooks.mjs", /if \(!timingSafeEqual\(([^)]*\)), expected\)\)/, "if (false)", "drop the signature comparison"));
      },
    },
    {
      id: "no-verifier",
      describe: "the kit exports no webhook verifier in TypeScript or Python",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: WEBHOOK_SPEC, flags: ["--config", join(repoRoot(), PROJECT)] });
        return fx.mutate(
          base,
          editJson(
            "package.json",
            (value) => {
              const pkg = value as { exports?: Record<string, unknown> };
              for (const key of Object.keys(pkg.exports ?? {})) if (/webhook/i.test(key)) delete pkg.exports![key];
              return pkg;
            },
            "drop the ./webhooks export",
          ),
          replaceInFiles(["src/*/webhooks.py"], /^def verify_webhook\(/m, "def _verify_webhook(", "make the Python verifier private"),
        );
      },
    },
  ],
});

export const webhookCriteria = [a2];
