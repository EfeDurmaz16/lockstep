// ts-sdk byte rows over a real socket: S3 a file parameter takes every common input (File, Blob, Buffer
// or Uint8Array, a Node ReadStream, a fetch Response, the SDK's own file helper) and sends its bytes
// with a filename, and a stream input goes out without being buffered into one body (chunked); S4 a
// binary response comes back as bytes (a Response, Blob, ArrayBuffer, Uint8Array or stream), never
// decoded as text. Kits: the operations are found by property in the spec (a multipart body with a
// binary field; a success media type that is not JSON or text). Exemplars: a role must bind them.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { roleWhere, type RoleBinding } from "../../core/roles.js";
import { specOperationFor } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { tsBinding } from "./probe.js";
import { ref } from "./refs.js";
import { isBinaryType, multipartFileFields, namedRoleWhere, successTypes } from "./specread.js";
import { constructPrelude, CONSTRUCT_EXPORT, tsPackage } from "./support.js";

/** ff fb 90 00 80 c3 is an MP3 frame header followed by bytes that are not valid UTF-8. */
const BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x80, 0xc3, 0x00, 0x01, 0xfe, 0x7f, 0x41, 0x0a]);

function specOp(ctx: Pick<RunContext, "spec" | "subject">, opKey: string) {
  const model = ctx.spec();
  if (!model) return undefined;
  return specOperationFor(model, opKey, new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!)));
}

/** A binding for an operation whose success response is bytes: the exemplar's binary role, or found by media type in a kit's spec. */
function binaryRole(ctx: Pick<RunContext, "spec" | "subject" | "role">): { role: RoleBinding; type: string } | undefined {
  const model = ctx.spec();
  if (!model) {
    const role = ctx.role("binary");
    return role ? { role, type: "application/octet-stream" } : undefined;
  }
  const typeOf = (opKey: string): string | undefined => {
    const op = specOp(ctx, opKey);
    return op ? successTypes(model, op).find(isBinaryType) : undefined;
  };
  const role = roleWhere(ctx, "binary", (opKey) => Boolean(typeOf(opKey)));
  const type = role ? typeOf(role.opKey) : undefined;
  return role && type ? { role, type } : undefined;
}

/**
 * Every binary download S4 measures on a kit: the first operation that answers bytes only, and the first
 * that answers bytes or an event stream (the non-stream form must still be bytes).
 */
function binaryRoles(ctx: Pick<RunContext, "spec" | "subject" | "role">): Array<{ role: RoleBinding; type: string; mixed: boolean }> {
  const model = ctx.spec();
  if (!model) {
    const one = binaryRole(ctx);
    return one ? [{ ...one, mixed: false }] : [];
  }
  const typesOf = (opKey: string): string[] => {
    const op = specOp(ctx, opKey);
    return op ? successTypes(model, op) : [];
  };
  const out: Array<{ role: RoleBinding; type: string; mixed: boolean }> = [];
  for (const mixed of [false, true]) {
    const test = (opKey: string): boolean => {
      const types = typesOf(opKey);
      const streams = types.some((type) => /event-stream/.test(type));
      return types.some(isBinaryType) && streams === mixed;
    };
    const role = roleWhere(ctx, "binary", test);
    if (role && test(role.opKey) && !out.some((entry) => entry.role.opKey === role.opKey)) out.push({ role, type: typesOf(role.opKey).find(isBinaryType)!, mixed });
  }
  return out;
}

/**
 * A binding for an operation with a multipart file field, and the field. A kit's is found in its spec;
 * an exemplar's is an "upload" role in its roles.json whose body names the file field with the value
 * "$file" (bench.roles/v1 keeps any role key it is given).
 */
function uploadRole(ctx: Pick<RunContext, "spec" | "subject" | "role">): { role: RoleBinding; field: string } | undefined {
  const model = ctx.spec();
  if (!model) {
    const role = (ctx.role as unknown as (name: string) => RoleBinding | undefined)("upload");
    const body = role?.args.body;
    const field = body && typeof body === "object" ? Object.entries(body as Record<string, unknown>).find(([, value]) => value === "$file")?.[0] : undefined;
    return role && field ? { role, field } : undefined;
  }
  const fieldOf = (opKey: string): string | undefined => {
    const op = specOp(ctx, opKey);
    return op ? multipartFileFields(model, op)?.[0] : undefined;
  };
  for (const name of ["create", "update"] as const) {
    const role = roleWhere(ctx, name, (opKey) => Boolean(fieldOf(opKey)));
    const field = role ? fieldOf(role.opKey) : undefined;
    if (role && field) return { role, field };
  }
  // An exemplar with a pinned spec: roleWhere hands back its create role as written (a JSON create), so
  // the upload its roles.json names is asked for by name, and the spec must give it a multipart file field.
  const named = namedRoleWhere<RoleBinding>(ctx, ["upload"], (opKey) => Boolean(fieldOf(opKey)));
  const field = named ? fieldOf(named.opKey) : undefined;
  return named && field ? { role: named, field } : undefined;
}

const S4_SOURCE = (prelude: string, binding: unknown) => `// bench ts-sdk/S4: what a binary download gives back
${prelude}${CONSTRUCT_EXPORT}
const BINDING = ${JSON.stringify(binding)};
async function bytesOf(value) {
  if (typeof value === "string") return { kind: "string", hex: Buffer.from(value, "utf8").toString("hex") };
  if (value == null) return { kind: String(value) };
  if (typeof Response !== "undefined" && value instanceof Response) return { kind: "Response", hex: Buffer.from(await value.arrayBuffer()).toString("hex") };
  if (typeof Blob !== "undefined" && value instanceof Blob) return { kind: "Blob", hex: Buffer.from(await value.arrayBuffer()).toString("hex") };
  if (value instanceof ArrayBuffer) return { kind: "ArrayBuffer", hex: Buffer.from(value).toString("hex") };
  if (ArrayBuffer.isView(value)) return { kind: value.constructor.name, hex: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex") };
  if (typeof value.getReader === "function") { const chunks = []; const reader = value.getReader(); for (;;) { const { done, value: chunk } = await reader.read(); if (done) break; chunks.push(Buffer.from(chunk)); } return { kind: "ReadableStream", hex: Buffer.concat(chunks).toString("hex") }; }
  if (typeof value[Symbol.asyncIterator] === "function") { const chunks = []; for await (const chunk of value) chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk)); return { kind: "AsyncIterable", hex: Buffer.concat(chunks).toString("hex") }; }
  if (typeof value.arrayBuffer === "function") return { kind: value.constructor ? value.constructor.name : "object", hex: Buffer.from(await value.arrayBuffer()).toString("hex") };
  return { kind: value.constructor ? value.constructor.name : typeof value };
}
export async function invoke(ctx) {
  let owner; let fn = ctx.client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const values = BINDING.args.map((slot) => slot.slot === "path" ? ctx.args.path[slot.name] : ctx.args[slot.slot]);
  try { return { ok: true, ...(await bytesOf(await fn.apply(owner, values))) }; }
  catch (error) { return { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) }; }
}
`;

export const s4 = defineCriterion({
  id: "ts-sdk/S4",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 606, ".asResponse() returns the raw Response"), ref.azure("docs/typescript/design.md", 175, "ts-return-document-raw-stream")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const model = ctx.spec();
    if (model && !model.operations.some((op) => successTypes(model, op).some(isBinaryType))) return { na: "no operation of the spec answers bytes" };
    return true;
  },
  async run(ctx) {
    const found = binaryRoles(ctx);
    if (!found.length) return ctx.unknown(ctx.spec() ? "the spec's binary downloads are on operations no role can call" : "no binary role is bound for this subject (an exemplar's roles.json names none), so no download can be called");
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const passes: string[] = [];
    for (const { role, type, mixed } of found) {
      const binding = tsBinding(ctx.subject, role.opKey);
      if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`, evidence);
      const adapter = join(ctx.scratch, `s4-adapter-${passes.length + failures.length}.mjs`);
      writeFileSync(adapter, S4_SOURCE(constructPrelude(ctx.subject), binding));
      const worker = await ctx.worker("ts", { adapter, bindings: { "probe:s4": { kind: "adapter" } as OpBinding } });
      const result = await worker.call("probe:s4", role.args, "call", { script: { steps: [{ match: role.match, respond: [{ status: 200, headers: { "content-type": type }, body: { base64: BYTES.toString("base64") } }] }] } });
      if (result.outcome.kind !== "value") return ctx.unknown(`the probe failed: ${result.outcome.error.message.slice(0, 200)}`, evidence);
      const report = result.outcome.value as { ok: boolean; kind?: string; hex?: string; name?: string; message?: string };
      const label = `${role.opKey}${mixed ? " (also declares an event stream)" : ""}`;
      evidence.push({ kind: "wire", summary: `${label} answered ${BYTES.length} bytes ${BYTES.toString("hex")} as ${type}; the SDK returned ${report.ok ? `${report.kind} ${report.hex ?? ""}` : `${report.name}: ${report.message}`}` });
      if (!report.ok) failures.push(`${label}: a ${type} download throws ${report.name}: ${String(report.message).slice(0, 100)}`);
      else if (report.kind === "string") failures.push(`${label}: a ${type} download is decoded as text (${report.hex === BYTES.toString("hex") ? "bytes survive only by chance" : "the bytes are corrupted"})`);
      else if (report.hex !== BYTES.toString("hex")) failures.push(`${label}: a ${type} download returns a ${report.kind} whose bytes differ from what the server sent`);
      else passes.push(`${label} returns a ${report.kind} with the exact bytes`);
    }
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    return ctx.pass(passes.join("; "), evidence);
  },
  redFixtures: [
    {
      id: "bytes-as-text",
      describe: "the binary download is read through the text path",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/media.yaml" });
        return fx.mutate(base, replaceInFile("dist/sdk/resources/files.mjs", '"response": { "kind": "bytes" }, "accept": "application/octet-stream"', '"response": { "kind": "text" }, "accept": "application/octet-stream"', "the download is not raw"));
      },
    },
  ],
});

const INPUTS = ["File", "Blob", "Uint8Array", "Buffer", "ReadStream", "Response", "file helper"] as const;

const S3_SOURCE = (prelude: string, binding: unknown, field: string, file: string, bytesHex: string) => `// bench ts-sdk/S3: one upload per input kind
import { createReadStream } from "node:fs";
${prelude}
const BINDING = ${JSON.stringify(binding)};
const FIELD = ${JSON.stringify(field)};
const BYTES = Buffer.from(${JSON.stringify(bytesHex)}, "hex");
const HELPERS = ["toFile", "Upload", "FileUpload", "fileFrom", "toUploadable"];
let sdkModule;
export function construct(ctx) { sdkModule = ctx.module; return benchConstruct(ctx); }
async function input(kind) {
  switch (kind) {
    case "File": return new File([BYTES], "bench.bin", { type: "application/octet-stream" });
    case "Blob": return new Blob([BYTES], { type: "application/octet-stream" });
    case "Uint8Array": return new Uint8Array(BYTES);
    case "Buffer": return Buffer.from(BYTES);
    case "ReadStream": return createReadStream(${JSON.stringify(file)});
    case "Response": return new Response(BYTES, { headers: { "content-type": "application/octet-stream" } });
    case "file helper": {
      for (const name of HELPERS) {
        const helper = sdkModule && sdkModule[name];
        if (typeof helper !== "function") continue;
        const isClass = /^class\\b/.test(Function.prototype.toString.call(helper));
        return { helper: name, value: isClass ? new helper(BYTES, "bench.bin", "application/octet-stream") : await helper(BYTES, "bench.bin", { type: "application/octet-stream" }) };
      }
      return { helper: null };
    }
  }
}
export async function invoke(ctx) {
  const kind = ctx.args.headers["x-bench-input"];
  let owner; let fn = ctx.client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  let value = await input(kind);
  let helper;
  if (kind === "file helper") { helper = value.helper; if (!helper) return { ok: false, missing: true }; value = value.value; }
  const headers = Object.fromEntries(Object.entries(ctx.args.headers).filter(([name]) => name !== "x-bench-input"));
  const args = { ...ctx.args, headers, body: { ...(ctx.args.body && typeof ctx.args.body === "object" ? ctx.args.body : {}), [FIELD]: value } };
  const values = BINDING.args.map((slot) => slot.slot === "path" ? args.path[slot.name] : args[slot.slot]);
  try { await fn.apply(owner, values); return { ok: true, helper }; }
  catch (error) { return { ok: false, helper, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 160) }; }
}
`;

/** The part of a multipart body named `field`: its filename and bytes. */
function partOf(contentType: string | undefined, body: Buffer, field: string): { filename?: string; bytes: Buffer } | undefined {
  const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? "");
  const marker = boundary?.[1] ?? boundary?.[2];
  if (!marker) return undefined;
  const delimiter = Buffer.from(`--${marker}`);
  let start = body.indexOf(delimiter);
  while (start >= 0) {
    const next = body.indexOf(delimiter, start + delimiter.length);
    if (next < 0) break;
    const part = body.subarray(start + delimiter.length, next);
    const split = part.indexOf("\r\n\r\n");
    if (split >= 0) {
      const head = part.subarray(0, split).toString("latin1");
      if (new RegExp(`name="${field}"`).test(head)) {
        const filename = /filename="([^"]*)"/.exec(head)?.[1];
        let bytes = part.subarray(split + 4);
        if (bytes.subarray(-2).toString("latin1") === "\r\n") bytes = bytes.subarray(0, -2);
        return { ...(filename !== undefined ? { filename } : {}), bytes };
      }
    }
    start = next;
  }
  return undefined;
}

// v2: on an exemplar with a pinned spec the upload is the "upload" role of its roles.json, checked against
// the spec (a multipart body with a binary field). v1 asked only the create and update roles there, which
// an exemplar's roles.json takes as written (a JSON create), so the row was unknown on openai-node
// although its roles bind POST /files. The role's "$file" placeholder is replaced by each input, never sent.
export const s3 = defineCriterion({
  id: "ts-sdk/S3",
  area: "ts-sdk",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 253, "fs.createReadStream, File, Response, toFile")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const model = ctx.spec();
    if (model && !model.operations.some((op) => multipartFileFields(model, op)?.length)) return { na: "no operation of the spec takes a multipart file" };
    return tsPackage(ctx.subject) ? true : { na: "the manifest names no TypeScript entry" };
  },
  async run(ctx) {
    const found = uploadRole(ctx);
    if (!found) return ctx.unknown(ctx.spec() ? "the spec's multipart uploads are on operations no role can call" : "no upload role is bound for this subject (its roles.json has no upload role with a \"$file\" body field), so no upload can be called");
    const { role, field } = found;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const file = join(ctx.scratch, "bench-upload.bin");
    writeFileSync(file, BYTES);
    const adapter = join(ctx.scratch, "s3-adapter.mjs");
    writeFileSync(adapter, S3_SOURCE(constructPrelude(ctx.subject), binding, field, file, BYTES.toString("hex")));
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:s3": { kind: "adapter" } as OpBinding } });
    const accepted: string[] = [];
    const refused: string[] = [];
    const evidence: EvidenceRef[] = [];
    let streamed: boolean | undefined;
    for (const kind of INPUTS) {
      const result = await worker.call("probe:s3", { ...role.args, headers: { ...role.args.headers, "x-bench-input": kind } }, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const report = result.outcome.kind === "value" ? (result.outcome.value as { ok: boolean; missing?: boolean; helper?: string; name?: string; message?: string }) : { ok: false, name: result.outcome.error.className, message: result.outcome.error.message };
      const exchange = result.wire[result.wire.length - 1];
      const contentType = exchange?.request.headers.find(([name]) => name === "content-type")?.[1];
      const part = exchange ? partOf(contentType, Buffer.from(exchange.request.bodyBase64, "base64"), field) : undefined;
      const exact = Boolean(part && part.bytes.equals(BYTES) && part.filename);
      if (kind === "ReadStream" && exchange) streamed = exchange.request.headers.some(([name, value]) => name === "transfer-encoding" && /chunked/i.test(value));
      const label = kind === "file helper" && report.helper ? `${report.helper}()` : kind;
      evidence.push({ kind: "wire", summary: `${label}: ${report.missing ? "the SDK exports no file helper" : !report.ok && !exchange ? `refused before sending (${report.name}: ${report.message})` : exact ? `the ${field} part carries the ${BYTES.length} bytes as ${part!.filename}` : `the ${field} part ${part ? `has ${part.bytes.length} bytes${part.filename ? "" : " and no filename"}` : "is missing"}`}` });
      // The row is about what the SDK sends: an input whose bytes and filename arrive is accepted even when
      // the SDK then stumbles on the scripted answer (reported in the evidence).
      if (exact && !report.ok) evidence.push({ kind: "result", summary: `${label}: sent, then the call threw ${report.name}: ${String(report.message).slice(0, 120)}` });
      (exact ? accepted : refused).push(label);
    }
    evidence.push({ kind: "wire", summary: `the ReadStream upload went out ${streamed ? "chunked (streamed)" : "with one buffered body"}` });
    if (!accepted.includes("Blob") && !accepted.includes("File")) return ctx.fail(`a Blob or File in ${field} does not arrive as a file part (${refused.join(", ")} refused or mangled)`, evidence);
    const gaps: string[] = [];
    if (refused.length) gaps.push(`${refused.join(", ")} not accepted`);
    if (!streamed) gaps.push("a stream input is buffered into one body, not streamed");
    if (gaps.length) return ctx.partial(`${accepted.join(", ")} arrive as file parts; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`every input kind (${accepted.join(", ")}) arrives as a file part with a filename, and a stream input is streamed`, evidence);
  },
  redFixtures: [
    {
      id: "blob-not-a-file",
      describe: "a Blob in a file field is walked as a plain object",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/media.yaml" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/multipart.mjs", '(typeof Blob !== "undefined" && value instanceof Blob) || value instanceof ArrayBuffer', "value instanceof ArrayBuffer", "Blob is not a file part"));
      },
    },
  ],
});
