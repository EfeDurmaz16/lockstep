// mcp section 4.11, telemetry: O1 (upstream requests name the product's MCP and its version, apart
// from SDK traffic), O2 (stdout carries only JSON-RPC, structured logs go to stderr without secrets,
// OpenTelemetry spans per tool call with gen_ai.tool.name, and a traceparent from _meta goes upstream).
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { getOrList } from "./errors.js";
import { ref } from "./refs.js";
import { brandWords, isSemver, packageInfo } from "./scope.js";
import { CANARY, routeFor, withMcp } from "./support.js";

export const o1 = defineCriterion({
  id: "mcp/O1",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("packages/mcp-core/src/version.ts", 23, "sentry-mcp/<version> (https://mcp.sentry.dev)"), ref.stripe("tools/typescript/src/shared/configuration.ts", undefined, "an MCP mode header")],
  applies: getOrList,
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const seen = await withMcp(ctx, { era: "legacy" }, async (session) => {
      const route = await routeFor(ctx, session, role.opKey);
      if (!route) return undefined;
      const outcome = await session.call(route.tool, route.args(role.args), { script });
      const info = (session.handshake?.serverInfo ?? {}) as Record<string, unknown>;
      return { ua: outcome.wire[0] ? requestHeader(outcome.wire[0], "user-agent") : undefined, sent: outcome.wire.length, version: typeof info.version === "string" ? info.version : undefined };
    });
    if (!seen) return ctx.unknown(`no tool runs ${role.opKey}`);
    if (!seen.sent) return ctx.unknown(`the ${role.role} tool sent no request to read a User-Agent from`);
    const version = seen.version ?? packageInfo(ctx)?.version;
    evidence.push({ kind: "wire", summary: `MCP ${role.role} call: user-agent ${JSON.stringify(seen.ua ?? null)}; server version ${version ?? "?"}` });
    const ua = (seen.ua ?? "").toLowerCase();
    // SDK traffic of the same subject, when it ships an SDK.
    let sdkUa: string | undefined;
    for (const target of ["ts", "python"] as const) {
      if (!ctx.has(target)) continue;
      const worker = await ctx.worker(target).catch(() => undefined);
      if (!worker) continue;
      const result = await worker.call(role.opKey, role.args, "call", { script }).catch(() => undefined);
      const exchange = result?.wire[0];
      if (exchange) {
        sdkUa = requestHeader(exchange, "user-agent") ?? "";
        evidence.push({ kind: "wire", summary: `${target} SDK ${role.role} call: user-agent ${JSON.stringify(sdkUa)}` });
        break;
      }
    }
    if (!ua) return ctx.fail("MCP calls carry no User-Agent", evidence);
    if (!/mcp/.test(ua)) return ctx.fail(`the MCP User-Agent "${seen.ua}" does not say it is MCP traffic`, evidence);
    if (sdkUa !== undefined && sdkUa.toLowerCase() === ua) return ctx.fail("MCP and SDK calls send the same User-Agent", evidence);
    const brands = brandWords(ctx);
    const branded = brands.some((brand) => ua.includes(brand));
    const versioned = version ? ua.includes(version.toLowerCase().replace(/^v/, "")) : /\d+\.\d+/.test(ua);
    const gaps = [...(branded ? [] : [`it does not name the product (${brands.join(", ")})`]), ...(versioned ? [] : [`it does not carry the server version${version ? ` ${version}` : ""}`]), ...(version && !isSemver(version) ? [`the server version ${version} is not semver`] : [])];
    if (gaps.length) return ctx.partial(`MCP traffic is marked (${seen.ua}); ${gaps.join("; ")}`, evidence);
    return ctx.pass(`MCP calls send "${seen.ua}": product, mcp and version${sdkUa !== undefined ? ", apart from the SDK's" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "sdk-user-agent",
      describe: "the server no longer marks its calls: they leave with the SDK's User-Agent",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", '"user-agent": SERVER.slug.replace(/_/g, "-") + "-mcp/" + SERVER.version, ', "", "drop the MCP User-Agent"));
      },
    },
  ],
});

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const TRACEPARENT = `00-${TRACE_ID}-00f067aa0ba902b7-01`;

/** Standard OpenTelemetry exporter settings pointing at the recording server, flushed fast. */
function otelEnv(url: string): Record<string, string> {
  return {
    OTEL_TRACES_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_ENDPOINT: url,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${url}/v1/traces`,
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    OTEL_SERVICE_NAME: "bench-mcp",
    OTEL_BSP_SCHEDULE_DELAY: "100",
    OTEL_SDK_DISABLED: "false",
  };
}

export const o2 = defineCriterion({
  id: "mcp/O2",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("docs/specification/2026-07-28/basic/index.mdx", 421, "trace context keys in _meta"), ref.sentry("TELEMETRY.md", undefined, "gen_ai.tool.name")],
  applies: getOrList,
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const server = await ctx.server();
    const otlp = { match: { method: "POST", pathPattern: "/v1/traces$" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: {} } }] };
    let stdout: string[] = [];
    let stderr = "";
    let tool = "";
    let traceparent: string | undefined;
    let ran = false;
    await withMcp(ctx, { env: otelEnv(server.url) }, async (session) => {
      const route = await routeFor(ctx, session, role.opKey);
      if (!route) return;
      ran = true;
      tool = route.tool;
      const ok = await session.call(route.tool, route.args(role.args), { script: { steps: [otlp, { match: role.match, respond: [role.ok()] }] }, meta: { traceparent: TRACEPARENT } });
      traceparent = ok.wire[0] ? requestHeader(ok.wire[0], "traceparent") : undefined;
      await session.call(route.tool, route.args(role.args), { script: { steps: [otlp, { match: role.match, respond: [role.error(500, { retryAfterS: 0 })] }] } });
      await session.call(route.tool, route.args(role.args), { script: { steps: [otlp, { match: role.match, respond: [role.error(404, { retryAfterS: 0 })] }] } });
      await new Promise((resolve) => setTimeout(resolve, 600));
      stdout = [...session.stdoutLines];
      stderr = session.stderr();
    }).then(
      () => undefined,
      (error: unknown) => evidence.push({ kind: "result", summary: `session: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}` }),
    );
    if (!ran) return ctx.unknown(`no tool runs ${role.opKey}`, evidence);
    // The exporter flushes on shutdown: give it a moment after the server was told to stop.
    await new Promise((resolve) => setTimeout(resolve, 800));
    const spans = server.exchanges().filter((exchange) => /\/v1\/traces$/.test(exchange.request.path));
    const spanText = spans.map((exchange) => Buffer.from(exchange.request.bodyBase64, "base64").toString("utf8")).join("\n");
    const toolSpans = /gen_ai\.tool\.name/.test(spanText) && spanText.includes(tool);
    const badStdout = stdout.filter((line) => {
      if (!line.trim()) return false;
      try {
        return (JSON.parse(line) as { jsonrpc?: unknown }).jsonrpc !== "2.0";
      } catch {
        return true;
      }
    });
    const lines = stderr.split("\n").filter((line) => line.trim() && !/^\(node:\d+\)|^\s*\(Use `node --trace/.test(line));
    const structured = lines.filter((line) => {
      try {
        return typeof JSON.parse(line) === "object";
      } catch {
        return false;
      }
    });
    const leaked = [...stdout, stderr, spanText].some((text) => text.includes(CANARY));
    const propagated = Boolean(traceparent && traceparent.includes(TRACE_ID));
    evidence.push(
      { kind: "result", summary: `stdout: ${stdout.length} lines, ${badStdout.length} not JSON-RPC${badStdout[0] ? ` (${badStdout[0].slice(0, 100)})` : ""}` },
      { kind: "result", summary: `stderr: ${lines.length} lines, ${structured.length} JSON${lines.length > structured.length ? `; unstructured: ${lines.find((line) => !structured.includes(line))!.slice(0, 100)}` : ""}; credential ${leaked ? "leaked" : "absent"}` },
      { kind: "wire", summary: `OTLP: ${spans.length} trace exports, ${toolSpans ? `a span carries gen_ai.tool.name ${tool}` : "no span with gen_ai.tool.name"}; traceparent from _meta ${propagated ? "reached the API" : `did not reach the API (${traceparent ?? "no header"})`}` },
    );
    if (badStdout.length) return ctx.fail(`stdout carries ${badStdout.length} lines that are not JSON-RPC: they corrupt the stdio transport`, evidence);
    if (leaked) return ctx.fail("the credential appears in the server's output or traces", evidence);
    if (!structured.length) return ctx.fail(`no structured log line on stderr over a success, a 500 and a 404${lines.length ? ` (${lines.length} plain lines)` : ""}: nothing to debug from`, evidence);
    const gaps = [...(lines.length > structured.length ? [`${lines.length - structured.length} stderr lines are not structured`] : []), ...(toolSpans ? [] : ["no OpenTelemetry span per tool call with gen_ai.tool.name"]), ...(propagated ? [] : ["a traceparent in _meta is not propagated upstream"])];
    if (gaps.length) return ctx.partial(`stdout is clean and stderr has ${structured.length} JSON log lines without the credential; ${gaps.join("; ")}`, evidence);
    return ctx.pass("stdout carries only JSON-RPC, stderr has structured logs without secrets, every tool call has a gen_ai span, and the traceparent goes upstream", evidence);
  },
  redFixtures: [
    {
      id: "logs-on-stdout",
      describe: "log lines go to stdout, into the stdio transport",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", 'log: (line) => { process.stderr.write(JSON.stringify(line) + "\\n"); },', 'log: (line) => { process.stdout.write(JSON.stringify(line) + "\\n"); },', "logs are written to stdout"));
      },
    },
  ],
});

export const telemetryCriteria = [o1, o2];
