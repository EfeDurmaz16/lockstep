// go-sdk streaming rows. S1: an operation that answers text/event-stream returns a stream type
// (Next, Current, Err, Close) through the wirekit Go host's stream mode: three events arrive typed, a
// ping event is not yielded as an item, and an in-stream error event becomes the typed API error.
// S2: binary bodies stream. A consumer program uploads 6 MiB from an io.Reader that never holds the
// bytes and downloads 6 MiB; the wire must carry the exact bytes (a multipart part with a filename and
// a content type, or the raw body), the download must come back as an io.Reader with the same bytes,
// and neither call may allocate the whole payload.
import { createHash } from "node:crypto";
import { WirekitError, type Respond } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import { roleWhere, type IrOperation, type RoleBinding, type Schema } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { probeOnce } from "./errors.js";
import { payloadByte } from "./goprobe.js";
import { ref } from "./refs.js";
import { goCall, goRun } from "./gocall.js";
import { goBindingFor, goModule, goReady, type GoBinding, type GoReady } from "./support.js";

function sse(events: Array<{ event?: string; data: string }>): Respond {
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: events } };
}

async function stream(ctx: RunContext, ready: GoReady, respond: Respond) {
  const role = ctx.role("stream")!;
  try {
    return await goCall(ctx, ready, role.opKey, role.args, "stream", { script: { steps: [{ match: role.match, respond: [respond] }] }, limit: 50, client: { maxRetries: 0 } });
  } catch (error) {
    if (error instanceof WirekitError && error.code === "unsupported-mode") return { unsupported: error.message };
    throw error;
  }
}

export const s1 = defineCriterion({
  id: "go-sdk/S1",
  area: "go-sdk",
  // v2: the stream is read through the bench Go driver (gocall.ts) instead of the wirekit Go host.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("packages/ssestream/ssestream.go", 236, 'case "error": builds an API error; Next, Current, Err, Close')],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return ctx.role("stream") ? true : { na: "the API has no text/event-stream operation" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = ctx.role("stream")!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const event = JSON.stringify(role.event?.() ?? {});
    const evidence: EvidenceRef[] = [];
    const clean = await stream(ctx, ready, sse([{ data: event }, { event: "ping", data: "{}" }, { data: event }, { data: event }]));
    if ("unsupported" in clean) return ctx.fail(`the streaming operation returns no stream type: ${clean.unsupported}`);
    const chunks = clean.outcome.kind === "value" ? (clean.outcome.chunks ?? []) : [];
    evidence.push({ kind: "wire", summary: `3 events and a ping: ${clean.outcome.kind === "error" ? `${clean.outcome.error.className}: ${clean.outcome.error.message.slice(0, 100)}` : `${chunks.length} items`}` });
    if (clean.outcome.kind === "error" || chunks.length < 3) return ctx.fail(`a stream of 3 events gave ${chunks.length} items${clean.outcome.kind === "error" ? ` and ${clean.outcome.error.className}` : ""}`, evidence);
    const errored = await stream(ctx, ready, sse([{ data: event }, { event: "error", data: JSON.stringify((role.error(500).body as { json?: unknown })?.json ?? { error: "bench" }) }]));
    if ("unsupported" in errored) return ctx.unknown(errored.unsupported);
    const typed = errored.outcome.kind === "error" && errored.outcome.error.isSdkError && errored.outcome.error.status !== undefined;
    evidence.push({ kind: "wire", summary: `an event then an error event: ${errored.outcome.kind === "error" ? `${errored.outcome.error.className} status ${errored.outcome.error.status ?? "-"}` : "no error"}` });
    if (!typed) return ctx.fail(`an in-stream error event does not become the typed API error (${errored.outcome.kind === "error" ? errored.outcome.error.className : "the stream ended cleanly"})`, evidence);
    if (chunks.length > 3) return ctx.partial(`events arrive typed and an error event is an API error, but the ping is yielded as an item (${chunks.length} items for 3 events)`, evidence);
    return ctx.pass("3 typed events, the ping skipped, and an in-stream error event surfaces as the typed API error", evidence);
  }),
  redFixtures: [
    {
      id: "error-event-as-data",
      describe: "an in-stream error event is decoded like any other event",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/stream.yaml" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/stream.go", 'if (s.dialect.ErrorEvent != "" && event == s.dialect.ErrorEvent) || (isJSON && s.errorPayload(generic)) {', 'if (s.dialect.ErrorEvent != "" && event == "bench-never") || (isJSON && event == "bench-never" && s.errorPayload(generic)) {', "treat error events as data"));
      },
    },
  ],
});

/** The schema behind a ref, one level. */
function deref(schema: Schema | undefined, schemas: Record<string, Schema>): Schema | undefined {
  return schema?.kind === "ref" ? schemas[schema.name] : schema;
}

function isBinary(schema: Schema | undefined, schemas: Record<string, Schema>): boolean {
  const target = deref(schema, schemas);
  if (!target) return false;
  if (target.kind === "string") return target.format === "binary";
  if (target.kind === "array") return isBinary(target.items, schemas);
  if (target.kind === "union") return target.variants.some((variant) => isBinary(variant, schemas));
  return false;
}

/** A write whose body is binary or carries a binary property (a multipart file). */
function uploads(_key: string, op: IrOperation, schemas: Record<string, Schema>): boolean {
  const body = deref(op.body, schemas);
  if (!body) return false;
  if (isBinary(body, schemas)) return true;
  return body.kind === "object" && Object.values(body.properties).some((inner) => isBinary(inner, schemas));
}

/** A read whose success response is binary. */
function downloads(_key: string, op: IrOperation, schemas: Record<string, Schema>): boolean {
  return isBinary(op.success, schemas);
}

/**
 * The upload and the download the row measures. A kit's are found in its model (roleWhere, so any
 * operation with the property counts); an exemplar's binary role is classed by its binding (a body
 * means an upload).
 */
function binaryRoles(ctx: ApplyContext): { upload?: RoleBinding; download?: RoleBinding } {
  const upload = roleWhere(ctx, "binary", uploads);
  const download = roleWhere(ctx, "binary", downloads);
  if (ctx.subject.kind === "exemplar") {
    const only = upload ?? download;
    const binding = only ? goBindingFor(ctx.subject, only.opKey) : undefined;
    return binding?.body ? { upload: only } : only ? { download: only } : {};
  }
  return { ...(upload && upload.opKey !== download?.opKey ? { upload } : {}), ...(download ? { download } : {}) };
}

const SIZE = 6 * 1024 * 1024;
const FILENAME = "bench-upload.bin";
const CONTENT_TYPE = "application/x-bench";

function payload(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  for (let index = 0; index < size; index += 1) bytes[index] = payloadByte(index);
  return bytes;
}

/** The multipart part (or the raw body) that carries the payload, with its filename and content type. */
function payloadOnWire(contentType: string, body: Buffer, expected: Buffer): { found: boolean; filename?: string; partType?: string; multipart: boolean } {
  const boundary = /boundary=("?)([^";]+)\1/i.exec(contentType)?.[2];
  if (!boundary) return { found: body.equals(expected), multipart: false };
  const marker = Buffer.from(`--${boundary}`);
  let start = body.indexOf(marker);
  while (start >= 0) {
    const next = body.indexOf(marker, start + marker.length);
    if (next < 0) break;
    const part = body.subarray(start + marker.length + 2, next - 2);
    const split = part.indexOf("\r\n\r\n");
    if (split >= 0) {
      const headers = part.subarray(0, split).toString("latin1");
      const content = part.subarray(split + 4);
      if (content.equals(expected)) {
        const filename = /filename="([^"]*)"/i.exec(headers)?.[1];
        const partType = /^content-type:\s*(.+)$/im.exec(headers)?.[1]?.trim();
        return { found: true, multipart: true, ...(filename ? { filename } : {}), ...(partType ? { partType } : {}) };
      }
    }
    start = next;
  }
  return { found: false, multipart: true };
}

type Part = { state: "ok" | "minor" | "broken" | "unknown"; note: string };

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

export const s2 = defineCriterion({
  id: "go-sdk/S2",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 1011, "upload params are typed as io.Reader"), ref.aws("service/s3/api_op_GetObject.go", 437, "Body io.ReadCloser")],
  // An exemplar's roles are hand-written data: no binary role there says nothing about the API (Stripe
  // takes multipart file uploads, GitHub serves release assets), so the row runs and says unknown.
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const roles = binaryRoles(ctx);
    return roles.upload || roles.download || ctx.subject.kind === "exemplar" ? true : { na: "the API has no binary upload or download operation" };
  },
  async run(ctx: RunContext) {
    const roles = binaryRoles(ctx);
    if (!roles.upload && !roles.download) return ctx.unknown("the exemplar's roles (roles.json) name no upload or download operation, so bench cannot tell whether the API has one");
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const expected = payload(SIZE);
    const sha = createHash("sha256").update(expected).digest("hex");
    const evidence: EvidenceRef[] = [];
    const parts: Part[] = [];
    const bound = (role: RoleBinding): GoBinding | undefined => goBindingFor(ctx.subject, role.opKey);

    if (roles.upload) {
      const role = roles.upload;
      const binding = bound(role);
      if (!binding) parts.push({ state: "unknown", note: `the manifest has no Go binding for ${role.opKey}` });
      else {
        const server = await ctx.server();
        const before = server.exchanges().length;
        const result = await probeOnce(ctx, ready, role, binding, [role.ok()], { binary: { mode: "upload", size: SIZE, filename: FILENAME, contentType: CONTENT_TYPE } });
        const exchange = server.exchanges().slice(before)[0];
        if ("error" in result) parts.push({ state: "unknown", note: result.error });
        else if (result.setup && /no io\.Reader|upload body/.test(result.setup)) parts.push({ state: "broken", note: `the upload ${result.setup.replace(/^[\w.]+ /, "")}` });
        else if (result.setup) parts.push({ state: "unknown", note: `the probe could not build the client: ${result.setup}` });
        else if (result.panic) parts.push({ state: "broken", note: `the upload panicked: ${result.panic.slice(0, 120)}` });
        else {
          const upload = result.upload;
          const body = exchange ? Buffer.from(exchange.request.bodyBase64, "base64") : Buffer.alloc(0);
          const contentType = exchange?.request.headers.find(([name]) => name === "content-type")?.[1] ?? "";
          const wire = payloadOnWire(contentType, body, expected);
          evidence.push({ kind: "wire", summary: `upload ${role.opKey}: field ${upload?.field ?? "?"} (${upload?.fieldType ?? "?"}), ${mib(body.length)} sent as ${contentType.split(";")[0] || "no content type"}; the exact ${mib(SIZE)} ${wire.found ? `arrived${wire.multipart ? ` in a part with filename ${wire.filename ?? "(none)"} and content type ${wire.partType ?? "(none)"}` : " as the body"}` : "did not arrive"}; ${mib(upload?.allocBytes ?? 0)} allocated during the call` });
          const reader = Boolean(upload && !/^(string|\[\]uint8)$/.test(upload.fieldType));
          if (!exchange) parts.push({ state: result.err ? "broken" : "unknown", note: `the upload sent no request${result.err ? `: ${result.err.error.slice(0, 100)}` : ""}` });
          else if (!reader) parts.push({ state: "broken", note: `the upload's file is a ${upload?.fieldType ?? "?"} field (${upload?.field}), not an io.Reader, so the caller must hold the whole file` });
          else if (!wire.found) parts.push({ state: "broken", note: "the uploaded bytes do not arrive unchanged" });
          else if ((upload?.allocBytes ?? 0) >= SIZE) parts.push({ state: "broken", note: `the upload buffers the whole file (${mib(upload!.allocBytes)} allocated for ${mib(SIZE)})` });
          else if (wire.multipart && (!wire.filename || !wire.partType)) parts.push({ state: "minor", note: `the upload streams, but its part has ${[!wire.filename ? "no filename" : "", !wire.partType ? "no content type" : ""].filter(Boolean).join(" and ")}` });
          else parts.push({ state: "ok", note: `the upload streams ${mib(SIZE)} from an io.Reader${wire.multipart ? ` with filename ${wire.filename} and content type ${wire.partType}` : ""}` });
        }
      }
    }

    if (roles.download) {
      const role = roles.download;
      const binding = bound(role);
      if (!binding) parts.push({ state: "unknown", note: `the manifest has no Go binding for ${role.opKey}` });
      else {
        const respond: Respond = { status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: expected.toString("base64") } };
        const result = await probeOnce(ctx, ready, role, binding, [respond], { binary: { mode: "download", size: SIZE, filename: FILENAME, contentType: CONTENT_TYPE } });
        if ("error" in result) parts.push({ state: "unknown", note: result.error });
        else if (result.setup) parts.push({ state: "unknown", note: `the probe could not build the client: ${result.setup}` });
        else if (result.panic) parts.push({ state: "broken", note: `the download panicked: ${result.panic.slice(0, 120)}` });
        else {
          const download = result.download;
          evidence.push({ kind: "result", summary: `download ${role.opKey}: returns ${download?.type ?? "nothing"}, ${download ? `${mib(download.bytes)} read, sha256 ${download.sha256 === sha ? "matches" : "differs"}, ${mib(download.allocBytes)} allocated before reading` : result.err ? result.err.error.slice(0, 100) : "no value"}` });
          const streamed = Boolean(download && !/^(string|\[\]uint8|\*\[\]uint8)$/.test(download.type) && download.bytes > 0);
          if (result.err || !download) parts.push({ state: "broken", note: `the download fails: ${result.err?.error.slice(0, 100) ?? "no value"}` });
          else if (download.sha256 !== sha) parts.push({ state: "broken", note: `the downloaded bytes differ (${download.bytes} bytes read for ${SIZE})` });
          else if (!streamed) parts.push({ state: "broken", note: `the download returns ${download.type}, the whole body in memory, not an io.ReadCloser` });
          else if (download.allocBytes >= SIZE) parts.push({ state: "broken", note: `the download buffers the whole body before returning (${mib(download.allocBytes)} allocated)` });
          else parts.push({ state: "ok", note: `the download returns ${download.type} and streams the exact bytes` });
        }
      }
    }

    const notes = parts.map((part) => part.note);
    if (parts.some((part) => part.state === "unknown") && !parts.some((part) => part.state === "broken")) return ctx.unknown(notes.join("; "), evidence);
    if (parts.every((part) => part.state === "ok")) return ctx.pass(notes.join("; "), evidence);
    if (!parts.some((part) => part.state === "ok" || part.state === "minor")) return ctx.fail(notes.join("; "), evidence);
    return ctx.partial(notes.join("; "), evidence);
  },
  redFixtures: [
    {
      id: "buffered-download",
      describe: "the binary download reads the whole body into memory before returning it",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/go-sdk/red/binary.yaml" });
        return fx.mutate(
          base,
          replaceInFiles(
            ["go/internal/runtime/client.go"],
            "\tif target, ok := out.(*io.ReadCloser); ok {\n\t\t*target = res.Body\n\t\treturn nil\n\t}\n",
            "\tif target, ok := out.(*io.ReadCloser); ok {\n\t\tdata, err := io.ReadAll(res.Body)\n\t\t_ = res.Body.Close()\n\t\tif err != nil {\n\t\t\treturn c.transportFailure(op, KindConnection, withoutURL(err))\n\t\t}\n\t\t*target = io.NopCloser(bytes.NewReader(data))\n\t\treturn nil\n\t}\n",
            "buffer every binary download",
          ),
        );
      },
    },
  ],
});

export const criteria = [s1, s2];
