// docs/S2 (owner PR 9): uploads accept native file types in every shipped SDK (TypeScript: Blob,
// bytes, a stream; Python: bytes, an open file, a path; Go: an io.Reader), and downloads stream
// without buffering. The upload and the download are found by property: in a kit's spec (a multipart
// body with a binary field; a first 2xx answer whose media type is bytes), read by bench; on an
// exemplar, the "upload" role (a body field whose value is "$file") and the "binary" role of its
// roles.json. Never by an operation name.
//
// How each part is measured:
// - Upload, TypeScript and Python: a probe adapter passes each native value in the file field and the
//   recording server parses the multipart body: the part must carry the exact bytes and a filename.
// - Download, TypeScript and Python: the server sends 24 KiB in 6 chunks 400 ms apart. A streaming SDK
//   hands back a value before the body is done and gives the first bytes early; a buffering SDK
//   returns only after the last chunk. The bytes must arrive unchanged (sha256).
// - Go: read from the declared types (the upload field's type, the download method's results),
//   because a Go value of the wrong static type cannot be passed at all. This half is labeled as read.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Exchange, OpBinding, Respond, Script } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { editJson, replaceInFile } from "../../core/mutation.js";
import { roleWhere, type RoleBinding } from "../../core/roles.js";
import { deref, specOperationFor, type SpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { pyBinding } from "../py-sdk/support.js";
import { bindingFor, LABEL, sdkTargets, type SdkTarget } from "./probe.js";
import { ref } from "./refs.js";
import { tsPackage } from "./support.js";

const FILE_SPEC = "file:bench/criteria/docs/red/files.yaml";

/** 24 KiB that are not valid UTF-8 (an MP3 frame header, then a counting pattern), so a text decode shows. */
const BYTES = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x80, 0xc3]), Buffer.from(Array.from({ length: 24 * 1024 - 6 }, (_, index) => (index * 31 + 7) % 256))]);
const SHA = createHash("sha256").update(BYTES).digest("hex");
const CHUNK = 4 * 1024;
const INTERVAL_MS = 400;
/** The last chunk leaves the server about (chunks - 1) x interval after the first. */
const BODY_MS = (Math.ceil(BYTES.length / CHUNK) - 1) * INTERVAL_MS;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function rawOperation(model: SpecModel, method: string, path: string): Json | undefined {
  const paths = (model.root as { paths?: Json }).paths;
  const item = isObject(paths) ? deref(model.root, paths[path]) : undefined;
  const raw = isObject(item) ? deref(model.root, item[method.toLowerCase()]) : undefined;
  return isObject(raw) ? raw : undefined;
}

/** Media types of the first 2xx answer. */
function successTypes(model: SpecModel, method: string, path: string): string[] {
  const responses = rawOperation(model, method, path)?.responses;
  if (!isObject(responses)) return [];
  const code = Object.keys(responses).filter((status) => /^2\d\d$/.test(status)).sort()[0];
  const response = code ? deref(model.root, responses[code]) : undefined;
  return isObject(response) && isObject(response.content) ? Object.keys(response.content).map((type) => type.split(";")[0]!.trim().toLowerCase()) : [];
}

/** A media type that carries bytes: not JSON, text, XML, a form or an event stream. */
function isBinaryType(type: string): boolean {
  return /\//.test(type) && !/json|^text\/|xml|event-stream|x-www-form-urlencoded|multipart/.test(type);
}

/** The multipart body's file fields (string, format binary, or a contentMediaType). */
function multipartFileFields(model: SpecModel, method: string, path: string): string[] {
  const body = deref(model.root, rawOperation(model, method, path)?.requestBody);
  const content = isObject(body) && isObject(body.content) ? body.content : {};
  const type = Object.keys(content).find((name) => /multipart\/form-data/i.test(name));
  const schema = type && isObject(content[type]) ? deref(model.root, (content[type] as Json).schema) : undefined;
  if (!isObject(schema) || !isObject(schema.properties)) return [];
  return Object.entries(schema.properties)
    .filter(([, value]) => {
      const field = deref(model.root, value);
      return isObject(field) && field.type === "string" && (field.format === "binary" || field.contentMediaType !== undefined);
    })
    .map(([name]) => name);
}

function specOf(ctx: Pick<ApplyContext, "spec" | "subject">, opKey: string) {
  const model = ctx.spec();
  return model ? specOperationFor(model, opKey, new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!))) : undefined;
}

/** The "upload" role of a roles.json: the role and the body field whose value is "$file". */
function namedUpload(ctx: Pick<ApplyContext, "role">): { role: RoleBinding; field: string } | undefined {
  const role = (ctx.role as unknown as (name: string) => RoleBinding | undefined)("upload");
  const body = role?.args.body;
  const field = isObject(body) ? Object.entries(body).find(([, value]) => value === "$file")?.[0] : undefined;
  return role && field ? { role, field } : undefined;
}

/**
 * The upload: an operation whose multipart body has a file field, and that field. With a spec, the
 * create or update role when the spec gives its body a file field; else (v2) the "upload" role a
 * roles.json names, when the spec gives that operation a multipart file field too. v1 stopped at the
 * create and update roles, so a subject whose create role is a JSON operation and whose upload is
 * bound under its own role had "no upload operation is bound" although both the spec and the roles
 * name one.
 */
function uploadOf(ctx: Pick<ApplyContext, "spec" | "subject" | "role">): { role: RoleBinding; field: string } | undefined {
  const model = ctx.spec();
  if (!model) return namedUpload(ctx);
  const fieldsOf = (opKey: string): string[] | undefined => {
    const op = specOf(ctx, opKey);
    return op ? multipartFileFields(model, op.method, op.path) : undefined;
  };
  for (const name of ["create", "update"] as const) {
    const role = roleWhere(ctx, name, (opKey) => Boolean(fieldsOf(opKey)?.length));
    const field = role ? fieldsOf(role.opKey)?.[0] : undefined;
    if (role && field) return { role, field };
  }
  const named = namedUpload(ctx);
  if (!named) return undefined;
  const fields = fieldsOf(named.role.opKey);
  // The spec does not list the operation: the role is taken as written. It lists it with no file field: not an upload.
  if (!fields) return named;
  if (!fields.length) return undefined;
  return { role: named.role, field: fields.includes(named.field) ? named.field : fields[0]! };
}

/** The download: an operation whose first 2xx answer is bytes, and its media type. */
function downloadOf(ctx: Pick<ApplyContext, "spec" | "subject" | "role">): { role: RoleBinding; type: string } | undefined {
  const model = ctx.spec();
  if (!model) {
    const role = ctx.role("binary");
    return role ? { role, type: "application/octet-stream" } : undefined;
  }
  const typeOf = (opKey: string): string | undefined => {
    const op = specOf(ctx, opKey);
    return op ? successTypes(model, op.method, op.path).find(isBinaryType) : undefined;
  };
  const role = roleWhere(ctx, "binary", (opKey) => Boolean(typeOf(opKey)));
  const type = role ? typeOf(role.opKey) : undefined;
  return role && type ? { role, type } : undefined;
}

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
      if (new RegExp(`name="${field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(head)) {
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

/** Whether the last request of a call carried the file as a part with the exact bytes and a filename. */
function uploaded(wire: readonly Exchange[], field: string): { exact: boolean; note: string } {
  const exchange = wire[wire.length - 1];
  if (!exchange) return { exact: false, note: "nothing was sent" };
  const contentType = exchange.request.headers.find(([name]) => name === "content-type")?.[1];
  const part = partOf(contentType, Buffer.from(exchange.request.bodyBase64, "base64"), field);
  if (!part) return { exact: false, note: `the ${field} part is missing (${contentType?.split(";")[0] ?? "no content type"})` };
  if (!part.bytes.equals(BYTES)) return { exact: false, note: `the ${field} part has ${part.bytes.length} bytes, not the ${BYTES.length} given` };
  if (!part.filename) return { exact: false, note: `the ${field} part has the bytes but no filename` };
  return { exact: true, note: `the ${field} part carries the ${BYTES.length} bytes as ${part.filename}` };
}

function slowDownload(role: RoleBinding, type: string): Script {
  const respond: Respond = { status: 200, headers: { "content-type": type, "content-length": String(BYTES.length) }, body: { base64: BYTES.toString("base64") } };
  return { steps: [{ match: role.match, fault: { kind: "slow-body", chunkBytes: CHUNK, intervalMs: INTERVAL_MS }, faultOn: [0], respond: [respond] }] };
}

interface DownloadReport {
  ok: boolean;
  kind?: string;
  returnMs?: number;
  firstMs?: number;
  totalMs?: number;
  sha?: string;
  length?: number;
  name?: string;
  message?: string;
}

interface LangResult {
  target: SdkTarget;
  /** Native kinds tried and whether each arrived as a file part. */
  upload?: Array<{ kind: string; exact: boolean; note: string }>;
  uploadNote?: string;
  download?: { streamed: boolean; exact: boolean; text: boolean; note: string };
  /** Go: read from types, not run. */
  read?: boolean;
  unknown?: string;
}

/** A download report as one finding: streamed, the bytes exact, decoded as text. */
function judgeDownload(report: DownloadReport): { streamed: boolean; exact: boolean; text: boolean; note: string } {
  if (!report.ok) return { streamed: false, exact: false, text: false, note: `the download threw ${report.name}: ${String(report.message).slice(0, 120)}` };
  const exact = report.sha === SHA;
  const text = report.kind === "string" || report.kind === "str";
  const streamed = report.returnMs !== undefined && report.firstMs !== undefined && report.returnMs < BODY_MS / 2 && report.firstMs < BODY_MS * 0.6;
  return { streamed, exact, text, note: `a ${BYTES.length}-byte body sent over ${BODY_MS} ms came back as ${report.kind} after ${report.returnMs} ms, first bytes at ${report.firstMs} ms, all at ${report.totalMs} ms; ${exact ? "bytes exact" : `${report.length ?? 0} bytes, not the ones sent`}` };
}

// ---------------------------------------------------------------------------------------------
// TypeScript

const TS_KINDS = ["Blob", "bytes", "stream"] as const;

const TS_SOURCE = String.raw`// bench docs/S2 probe adapter (bench/criteria/docs/files.ts)
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
const CONFIG = __CONFIG__;
const OWN = CONFIG.own ? await import(CONFIG.own) : undefined;
const BYTES = Buffer.from(CONFIG.hex, "hex");
const isClass = (value) => typeof value === "function" && typeof value.prototype === "object";
function pickClass(mod) {
  if (CONFIG.clientExport && isClass(mod[CONFIG.clientExport])) return mod[CONFIG.clientExport];
  const named = Object.entries(mod).find(([key, value]) => key.endsWith("Client") && isClass(value));
  return named ? named[1] : mod.default;
}
export async function construct(ctx) {
  if (OWN && typeof OWN.construct === "function") return OWN.construct(ctx);
  const Client = pickClass(ctx.module);
  return new Client({ baseUrl: ctx.baseUrl, ...ctx.credentials, ...(ctx.options ?? {}) });
}
function resolve(root, path) {
  let owner; let fn = root;
  for (const key of path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  return typeof fn === "function" ? fn.bind(owner) : undefined;
}
const argsOf = (binding, args) => binding.args.map((slot) => (slot.slot === "path" ? args.path[slot.name] : args[slot.slot]));
function input(kind) {
  if (kind === "Blob") return new Blob([BYTES], { type: "application/octet-stream" });
  if (kind === "bytes") return new Uint8Array(BYTES);
  return createReadStream(CONFIG.file);
}
async function drain(value, started) {
  const hash = createHash("sha256");
  let length = 0; let firstMs; let kind;
  const take = (chunk) => { const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk); if (firstMs === undefined) firstMs = Math.round(performance.now() - started); hash.update(buffer); length += buffer.length; };
  if (typeof value === "string") { kind = "string"; take(value); }
  else if (value == null) { kind = String(value); }
  else if (typeof Response !== "undefined" && value instanceof Response) { kind = "Response"; const reader = value.body.getReader(); for (;;) { const { done, value: chunk } = await reader.read(); if (done) break; take(chunk); } }
  else if (typeof Blob !== "undefined" && value instanceof Blob) { kind = "Blob"; take(new Uint8Array(await value.arrayBuffer())); }
  else if (value instanceof ArrayBuffer) { kind = "ArrayBuffer"; take(new Uint8Array(value)); }
  else if (ArrayBuffer.isView(value)) { kind = value.constructor.name; take(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)); }
  else if (typeof value.getReader === "function") { kind = "ReadableStream"; const reader = value.getReader(); for (;;) { const { done, value: chunk } = await reader.read(); if (done) break; take(chunk); } }
  else if (typeof value[Symbol.asyncIterator] === "function") { kind = "AsyncIterable"; for await (const chunk of value) take(chunk); }
  else if (value.body && typeof value.body.getReader === "function") { kind = (value.constructor && value.constructor.name) || "object"; const reader = value.body.getReader(); for (;;) { const { done, value: chunk } = await reader.read(); if (done) break; take(chunk); } }
  else if (typeof value.arrayBuffer === "function") { kind = (value.constructor && value.constructor.name) || "object"; take(new Uint8Array(await value.arrayBuffer())); }
  else kind = (value.constructor && value.constructor.name) || typeof value;
  return { kind, firstMs, totalMs: Math.round(performance.now() - started), sha: hash.digest("hex"), length };
}
export async function invoke(ctx) {
  if (ctx.opKey.startsWith("probe:upload:")) {
    const fn = resolve(ctx.client, CONFIG.upload.binding.path);
    if (!fn) return { ok: false, name: "NotAFunction", message: "the upload binding does not resolve" };
    const body = { ...(ctx.args.body && typeof ctx.args.body === "object" ? ctx.args.body : {}), [CONFIG.upload.field]: input(ctx.opKey.slice("probe:upload:".length)) };
    try { await fn(...argsOf(CONFIG.upload.binding, { ...ctx.args, body })); return { ok: true }; }
    catch (error) { return { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) }; }
  }
  const fn = resolve(ctx.client, CONFIG.download.binding.path);
  if (!fn) return { ok: false, name: "NotAFunction", message: "the download binding does not resolve" };
  const started = performance.now();
  let value;
  try { value = await fn(...argsOf(CONFIG.download.binding, ctx.args)); }
  catch (error) { return { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) }; }
  const returnMs = Math.round(performance.now() - started);
  try { return { ok: true, returnMs, ...(await drain(value, started)) }; }
  catch (error) { return { ok: false, name: "ReadFailed", message: String(error && error.message).slice(0, 200) }; }
}
`;

async function tsFiles(ctx: RunContext, upload: { role: RoleBinding; field: string } | undefined, download: { role: RoleBinding; type: string } | undefined, file: string): Promise<LangResult> {
  const uploadBinding = upload ? bindingFor(ctx.subject, upload.role.opKey, "ts") : undefined;
  const downloadBinding = download ? bindingFor(ctx.subject, download.role.opKey, "ts") : undefined;
  if (!uploadBinding && !downloadBinding) return { target: "ts", unknown: "the manifest binds neither file operation in TypeScript" };
  const adapter = join(ctx.scratch, "s2-ts-adapter.mjs");
  const own = ctx.subject.hosts?.ts?.adapter;
  const config = { own: own ? pathToFileURL(own).href : null, clientExport: tsPackage(ctx.subject)?.clientExport ?? null, hex: BYTES.toString("hex"), file, upload: uploadBinding ? { binding: uploadBinding, field: upload!.field } : null, download: downloadBinding ? { binding: downloadBinding } : null };
  writeFileSync(adapter, TS_SOURCE.replace("__CONFIG__", () => JSON.stringify(config)));
  const bindings: Record<string, OpBinding> = { "probe:download": { kind: "adapter" } };
  for (const kind of TS_KINDS) bindings[`probe:upload:${kind}`] = { kind: "adapter" };
  let worker;
  try {
    worker = await ctx.worker("ts", { adapter, bindings });
  } catch (error) {
    return { target: "ts", unknown: `the host did not start: ${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 160) : String(error)}` };
  }
  const out: LangResult = { target: "ts" };
  if (uploadBinding) {
    out.upload = [];
    for (const kind of TS_KINDS) {
      const result = await worker.call(`probe:upload:${kind}`, upload!.role.args, "call", { script: { steps: [{ match: upload!.role.match, respond: [upload!.role.ok()] }] } });
      const report = result.outcome.kind === "value" ? (result.outcome.value as { ok: boolean; name?: string; message?: string }) : { ok: false, name: result.outcome.error.className, message: result.outcome.error.message };
      const sent = uploaded(result.wire, upload!.field);
      out.upload.push({ kind, exact: sent.exact, note: result.wire.length ? sent.note : `refused before sending (${report.name}: ${String(report.message).slice(0, 100)})` });
    }
  } else out.uploadNote = "no TypeScript binding for the upload";
  if (downloadBinding) {
    const result = await worker.call("probe:download", download!.role.args, "call", { script: slowDownload(download!.role, download!.type) });
    const report = result.outcome.kind === "value" ? (result.outcome.value as DownloadReport) : { ok: false, name: result.outcome.error.className, message: result.outcome.error.message };
    out.download = judgeDownload(report);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Python

const PY_KINDS = ["bytes", "file", "path"] as const;

const PY_SOURCE = String.raw`# bench docs/S2 probe adapter (bench/criteria/docs/files.ts)
import hashlib
import importlib.util
import json
import pathlib
import time

CONFIG = json.loads(__CONFIG__)
BYTES = bytes.fromhex(CONFIG["hex"])

if CONFIG.get("own"):
    _spec = importlib.util.spec_from_file_location("bench_docs_s2_own", CONFIG["own"])
    _own = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_own)
    if callable(getattr(_own, "construct", None)):
        construct = _own.construct
    if callable(getattr(_own, "aconstruct", None)):
        aconstruct = _own.aconstruct


def _walk(root, path):
    for key in path:
        root = getattr(root, key, None)
        if root is None:
            return None
    return root


def _group(fields, values, out):
    names = {field["wire"]: field["name"] for field in fields or []}
    for key, value in (values or {}).items():
        if key in names:
            out[names[key]] = value


def _kwargs(binding, args, field=None, value=None):
    plan = binding.get("kwargs") or {}
    out = {}
    _group(plan.get("path"), args.get("path"), out)
    _group(plan.get("query"), args.get("query"), out)
    body = dict(args.get("body") or {}) if isinstance(args.get("body"), dict) else {}
    if field is not None:
        body[field] = value
    body_plan = plan.get("body")
    if body_plan and body:
        if body_plan.get("mode") == "fields":
            _group(body_plan.get("fields"), body, out)
        else:
            out[body_plan["name"]] = body
    return out


def _value(kind):
    if kind == "bytes":
        return BYTES
    if kind == "file":
        return open(CONFIG["file"], "rb")
    return pathlib.Path(CONFIG["file"])


def _error(error):
    return {"ok": False, "name": type(error).__name__, "message": str(error)[:200]}


def _drain(result, started):
    digest = hashlib.sha256()
    state = {"length": 0, "first": None}

    def take(chunk):
        if isinstance(chunk, str):
            chunk = chunk.encode("utf-8")
        if state["first"] is None:
            state["first"] = int((time.monotonic() - started) * 1000)
        digest.update(bytes(chunk))
        state["length"] += len(chunk)

    kind = type(result).__name__
    if isinstance(result, (bytes, bytearray, memoryview, str)):
        take(result)
    else:
        reader = None
        for name in ("iter_bytes", "iter_raw", "iter_content", "iter_chunks"):
            if callable(getattr(result, name, None)):
                reader = getattr(result, name)
                break
        if reader is not None:
            for chunk in reader():
                take(chunk)
        elif callable(getattr(result, "read", None)):
            while True:
                chunk = result.read(4096)
                if not chunk:
                    break
                take(chunk)
        elif hasattr(result, "content"):
            take(result.content)
        elif hasattr(result, "__iter__"):
            for chunk in result:
                take(chunk)
    close = getattr(result, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            pass
    return {"kind": kind, "firstMs": state["first"], "totalMs": int((time.monotonic() - started) * 1000), "sha": digest.hexdigest(), "length": state["length"]}


def invoke(client, key, args, mode, limit, options):
    if key.startswith("probe:upload:"):
        spec = CONFIG["upload"]
        fn = _walk(client, spec["binding"]["path"])
        if fn is None:
            return {"ok": False, "name": "NotAFunction", "message": "the upload binding does not resolve"}
        value = _value(key[len("probe:upload:"):])
        try:
            fn(**_kwargs(spec["binding"], args, spec["field"], value))
            return {"ok": True}
        except Exception as error:
            return _error(error)
        finally:
            if hasattr(value, "close"):
                value.close()
    spec = CONFIG["download"]
    fn = _walk(client, spec["binding"]["path"])
    if fn is None:
        return {"ok": False, "name": "NotAFunction", "message": "the download binding does not resolve"}
    started = time.monotonic()
    try:
        result = fn(**_kwargs(spec["binding"], args))
    except Exception as error:
        return _error(error)
    returned = int((time.monotonic() - started) * 1000)
    try:
        report = _drain(result, started)
    except Exception as error:
        return _error(error)
    report.update({"ok": True, "returnMs": returned})
    return report
`;

async function pyFiles(ctx: RunContext, upload: { role: RoleBinding; field: string } | undefined, download: { role: RoleBinding; type: string } | undefined, file: string): Promise<LangResult> {
  const uploadBinding = upload ? pyBinding(ctx, upload.role.opKey) : undefined;
  const downloadBinding = download ? pyBinding(ctx, download.role.opKey) : undefined;
  if (!uploadBinding && !downloadBinding) return { target: "python", unknown: "the manifest binds neither file operation in Python" };
  const adapter = join(ctx.scratch, "s2_py_adapter.py");
  const config = { own: ctx.subject.hosts?.python?.adapter ?? null, hex: BYTES.toString("hex"), file, upload: uploadBinding ? { binding: uploadBinding, field: upload!.field } : null, download: downloadBinding ? { binding: downloadBinding } : null };
  writeFileSync(adapter, PY_SOURCE.replace("__CONFIG__", () => JSON.stringify(JSON.stringify(config))));
  const bindings: Record<string, OpBinding> = { "probe:download": { kind: "adapter" } };
  for (const kind of PY_KINDS) bindings[`probe:upload:${kind}`] = { kind: "adapter" };
  let worker;
  try {
    worker = await ctx.worker("python", { adapter, bindings });
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0]!.slice(0, 160) : String(error);
    return { target: "python", unknown: `the host did not start: ${message}` };
  }
  const out: LangResult = { target: "python" };
  if (uploadBinding) {
    out.upload = [];
    for (const kind of PY_KINDS) {
      const result = await worker.call(`probe:upload:${kind}`, upload!.role.args, "call", { script: { steps: [{ match: upload!.role.match, respond: [upload!.role.ok()] }] } });
      const report = result.outcome.kind === "value" ? (result.outcome.value as { ok: boolean; name?: string; message?: string }) : { ok: false, name: result.outcome.error.className, message: result.outcome.error.message };
      const sent = uploaded(result.wire, upload!.field);
      out.upload.push({ kind, exact: sent.exact, note: result.wire.length ? sent.note : `refused before sending (${report.name}: ${String(report.message).slice(0, 100)})` });
    }
  } else out.uploadNote = "no Python binding for the upload";
  if (downloadBinding) {
    const result = await worker.call("probe:download", download!.role.args, "call", { script: slowDownload(download!.role, download!.type) });
    const report = result.outcome.kind === "value" ? (result.outcome.value as DownloadReport) : { ok: false, name: result.outcome.error.className, message: result.outcome.error.message };
    out.download = judgeDownload(report);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Go (read from the declared types)

function goSources(dir: string): string {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return "";
  }
  return names
    .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go") && statSync(join(dir, name)).isFile())
    .map((name) => readFileSync(join(dir, name), "utf8"))
    .join("\n");
}

const READER = /^(\*?os\.File|io\.(Reader|ReadCloser|ReadSeeker|ReadSeekCloser)|\*?multipart\.FileHeader)$/;
const STREAM_RESULT = /^(io\.(Reader|ReadCloser|ReadSeeker|ReadSeekCloser)|\*http\.Response)$/;

/** The result types of a Go method, by its name on a receiver whose type names the service. */
function goResults(source: string, service: string, method: string): string[] | undefined {
  const pattern = new RegExp(`func \\(\\w+ \\*?(\\w+)\\) ${method}\\(([^)]*)\\)\\s*(\\(([^)]*)\\)|[\\w.*\\[\\]]+)`, "g");
  const found = [...source.matchAll(pattern)];
  const pick = found.find((match) => match[1]!.toLowerCase().includes(service.toLowerCase())) ?? (found.length === 1 ? found[0] : undefined);
  if (!pick) return undefined;
  const results = pick[4] ?? pick[3]!;
  return results.split(",").map((part) => part.trim().split(/\s+/).pop()!).filter(Boolean);
}

/** The Go type of a struct field that carries the wire name `field` (by json or form tag, else by name). */
function goFieldType(source: string, struct: string, field: string): string | undefined {
  const body = new RegExp(`type ${struct} struct \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1];
  if (!body) return undefined;
  for (const line of body.split("\n")) {
    const match = /^\s*(\w+)\s+([^\s`]+)\s*(`[^`]*`)?/.exec(line);
    if (!match || line.trim().startsWith("//")) continue;
    const tag = match[3] ?? "";
    const tagged = new RegExp(`(json|form|multipart):"${field}[,"]`).test(tag);
    if (tagged || (!tag && match[1]!.toLowerCase() === field.toLowerCase())) return match[2];
  }
  return undefined;
}

function goFiles(ctx: RunContext, upload: { role: RoleBinding; field: string } | undefined, download: { role: RoleBinding; type: string } | undefined): LangResult {
  const dir = join(ctx.subject.root, ctx.subject.manifest?.packages.go?.dir ?? "go");
  const source = goSources(dir);
  if (!source) return { target: "go", unknown: `no Go source in ${dir}` };
  const out: LangResult = { target: "go", read: true };
  const uploadBinding = upload ? bindingFor(ctx.subject, upload.role.opKey, "go") : undefined;
  if (uploadBinding?.kind === "go") {
    const struct = (uploadBinding as { body?: { type?: string } }).body?.type;
    const type = struct ? goFieldType(source, struct.replace(/^\*/, ""), upload!.field) : undefined;
    const exact = Boolean(type && READER.test(type));
    out.upload = [{ kind: "io.Reader", exact, note: type ? `${struct}.${upload!.field} is declared ${type}${exact ? "" : type === "[]byte" ? ": bytes only, no reader" : ": not a reader or bytes"}` : `no field for ${upload!.field} on ${struct ?? "the body type"}` }];
  } else if (upload) out.uploadNote = "no Go binding for the upload";
  const downloadBinding = download ? bindingFor(ctx.subject, download.role.opKey, "go") : undefined;
  if (downloadBinding?.kind === "go") {
    const binding = downloadBinding as { service?: string; method?: string };
    const results = binding.service && binding.method ? goResults(source, binding.service, binding.method) : undefined;
    const first = results?.[0];
    const streamed = Boolean(first && STREAM_RESULT.test(first));
    out.download = { streamed, exact: Boolean(first), text: first === "string", note: first ? `${binding.service}.${binding.method} returns ${results!.join(", ")}` : `${binding.service}.${binding.method} was not found in the Go source` };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

export const s2 = defineCriterion({
  id: "docs/S2",
  area: "docs",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 253, "File uploads: fs.createReadStream, File, Response, toFile"), ref.stripeGo("README.md", 1, "FileParams take an io.Reader")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    const model = ctx.spec();
    if (model && !model.operations.some((op) => multipartFileFields(model, op.method, op.path).length || successTypes(model, op.method, op.path).some(isBinaryType))) return { na: "no operation of the spec takes a multipart file or answers bytes" };
    return true;
  },
  async run(ctx) {
    const upload = uploadOf(ctx);
    const download = downloadOf(ctx);
    if (!upload && !download) return ctx.unknown(ctx.spec() ? "the spec's file operations are on operations no role can call" : "no upload or binary role is bound for this subject (its roles.json names neither), so no file can be sent or fetched");
    const file = join(ctx.scratch, "bench-upload.bin");
    writeFileSync(file, BYTES);
    const results: LangResult[] = [];
    for (const target of sdkTargets(ctx)) {
      if (target === "ts") results.push(await tsFiles(ctx, upload, download, file));
      else if (target === "python") results.push(await pyFiles(ctx, upload, download, file));
      else results.push(goFiles(ctx, upload, download));
    }
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `upload ${upload ? `${upload.role.opKey} field ${upload.field}` : "none bound"}; download ${download ? `${download.role.opKey} (${download.type})` : "none bound"}` }];
    const hard: string[] = [];
    const soft: string[] = [];
    const unmeasured: string[] = [];
    for (const result of results) {
      const label = `${LABEL[result.target]}${result.read ? " (read from types)" : ""}`;
      if (result.unknown) {
        unmeasured.push(`${LABEL[result.target]}: ${result.unknown}`);
        continue;
      }
      if (result.upload) {
        evidence.push({ kind: result.read ? "file" : "wire", summary: `${label} upload: ${result.upload.map((entry) => `${entry.kind}: ${entry.note}`).join("; ")}` });
        const accepted = result.upload.filter((entry) => entry.exact).map((entry) => entry.kind);
        const refused = result.upload.filter((entry) => !entry.exact).map((entry) => entry.kind);
        if (!accepted.length) hard.push(`${LABEL[result.target]}: an upload takes no native file value (${refused.join(", ")} refused or mangled)`);
        else if (refused.length) soft.push(`${LABEL[result.target]}: an upload takes ${accepted.join(", ")} but not ${refused.join(", ")}`);
      } else if (result.uploadNote) unmeasured.push(`${LABEL[result.target]}: ${result.uploadNote}`);
      if (result.download) {
        evidence.push({ kind: result.read ? "file" : "wire", summary: `${label} download: ${result.download.note}` });
        if (!result.download.exact || result.download.text) hard.push(`${LABEL[result.target]}: a download does not come back as the bytes sent${result.download.text ? " (decoded as text)" : ""}`);
        else if (!result.download.streamed) soft.push(`${LABEL[result.target]}: a download is buffered, not streamed`);
      }
    }
    if (unmeasured.length) evidence.push({ kind: "text", summary: `not measured: ${unmeasured.join("; ")}` });
    const measured = results.filter((result) => !result.unknown && (result.upload || result.download));
    if (!measured.length) return ctx.unknown(`no SDK could be driven: ${unmeasured.join("; ")}`, evidence);
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    const halves = [upload ? "uploads take every native file value" : undefined, download ? "downloads stream" : undefined].filter(Boolean).join(" and ");
    if (unmeasured.length || !upload || !download) return ctx.unknown(`${halves} in ${measured.map((result) => LABEL[result.target]).join(", ")}; not measured: ${[...unmeasured, ...(upload ? [] : ["no upload operation is bound"]), ...(download ? [] : ["no download operation is bound"])].join("; ")}`, evidence);
    return ctx.pass(`in every shipped SDK ${halves} without buffering, and the bytes arrive unchanged`, evidence);
  },
  redFixtures: [
    {
      id: "blob-not-a-file",
      describe: "TypeScript only: a Blob in the file field is walked as a plain object, so no native value uploads",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: FILE_SPEC });
        return fx.mutate(
          base,
          editJson("surface-manifest.v2.json", (value) => {
            const manifest = value as { packages: Record<string, unknown> };
            delete manifest.packages.python;
            delete manifest.packages.go;
            return manifest;
          }, "judge the TypeScript SDK alone"),
          replaceInFile("dist/sdk/core/form.mjs", "        if (value instanceof Blob) {\n            const filename = value.name;", "        if (false) {\n            const filename = value.name;", "a Blob is not a file part"),
        );
      },
    },
  ],
});

export const fileCriteria = [s2];
