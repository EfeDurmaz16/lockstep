// py-sdk/L4: optional OpenTelemetry. One span per SDK call with HTTP semantic-convention attributes and
// trace-context propagation; near-zero cost when no OTel SDK is configured. A package with no module that
// refers to OpenTelemetry has no tracing (fail, the capability is absent). Otherwise the main call runs in
// the SDK's own interpreter plus opentelemetry-sdk (provisioned by uv, offline first) three ways: with
// OpenTelemetry blocked from import, with the API present and no provider, and with an in-memory exporter.
// uv runs offline: opentelemetry-sdk must be in uv's cache, else the row is unknown.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { pyBinding, pyPackage, pyprojectDir, readText } from "./support.js";

export const OTEL_SDK = "opentelemetry-sdk==1.44.0";
const CALLS = 20;

const PROBE = String.raw`# bench py-sdk/L4 OpenTelemetry probe (written by bench/criteria/py-sdk/otel.ts)
import importlib
import json
import sys
import time

config = json.loads(sys.argv[1])
mode = sys.argv[2]
if mode == "blocked":
    sys.modules["opentelemetry"] = None
out = {"mode": mode}
exporter = None
if mode == "traced":
    from opentelemetry import trace
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    trace.set_tracer_provider(provider)
try:
    module = importlib.import_module(config["module"])
    client = getattr(module, config["clientClass"])(base_url=config["baseUrl"], **config["credentials"])
    target = client
    for part in config["path"]:
        target = getattr(target, part)
    calls = config["calls"] if mode != "traced" else 1
    started = time.perf_counter()
    for _ in range(calls):
        target(**config["kwargs"])
    out["perCallMs"] = (time.perf_counter() - started) * 1000.0 / calls
    out["ok"] = True
except BaseException as error:
    out["ok"] = False
    out["error"] = type(error).__name__ + ": " + str(error)[:300]
if exporter is not None:
    out["spans"] = [{"name": span.name, "kind": str(span.kind), "attributes": {key: str(value) for key, value in dict(span.attributes or {}).items()}} for span in exporter.get_finished_spans()]
sys.stdout.write("BENCH-L4 " + json.dumps(out) + "\n")
`;

/** The uv command that runs Python with the SDK's runtime requirements (the host's own), plus extra requirements. */
function pythonCommand(ctx: RunContext, extra: string[]): string[] {
  const command = ctx.subject.hosts?.python?.hostCommand;
  if (command) {
    const args = command.args;
    const at = args.indexOf("--python");
    const version = at >= 0 ? args[at + 1]! : "3.12";
    const requirements = args.flatMap((arg, index) => (arg === "--with" ? [args[index + 1]!] : []));
    return ["run", "--no-project", "--python", version, ...[...requirements, ...extra].flatMap((requirement) => ["--with", requirement]), "python"];
  }
  // A kit: the interpreter line the wirekit host uses for kits (the kit's python floor, 3.9 by default)
  // and the runtime requirements the kit's own pyproject.toml declares.
  const floor = (ctx as OwnedRunContext).loadSpec("python").client?.options?.pythonFloor;
  const pkg = pyPackage(ctx.subject);
  const project = pkg ? pyprojectDir(pkg) : undefined;
  const toml = project ? (readText(join(project, "pyproject.toml")) ?? "") : "";
  const declared = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(toml)?.[1] ?? "";
  const requirements = [...declared.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
  // opentelemetry-sdk 1.44 needs Python 3.10 or newer; the probe runs on 3.12, a version every kit supports.
  const version = typeof floor === "string" && Number(floor.split(".")[1]) > 12 ? floor : "3.12";
  return ["run", "--no-project", "--python", version, ...[...requirements, ...extra].flatMap((requirement) => ["--with", requirement]), "python"];
}

export const l4 = defineCriterion({
  id: "py-sdk/L4",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("src/anthropic/_tracing.py", 40, "INSTRUMENTATION_SCOPE"), ref.azureGuide("docs/python/implementation.md", 167, "python-tracing-span-per-method")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject);
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = pyBinding(ctx, role.opKey);
    if (!pkg?.clientClass || !binding) return ctx.unknown("no Python client class or binding for the call role");
    const files = listFiles(pkg.dir).filter((file) => file.endsWith(".py"));
    const referring = files.filter((file) => /\bopentelemetry\b/.test(readFileSync(join(pkg.dir, file), "utf8")));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${referring.length} of ${files.length} package modules refer to opentelemetry${referring.length ? ` (${referring.slice(0, 3).join(", ")})` : ""}` }];
    if (!referring.length) return ctx.fail("no module of the package refers to OpenTelemetry, so SDK calls make no spans", evidence);

    const kwargs: Record<string, unknown> = {};
    for (const field of binding.kwargs.path) if (field.wire in role.args.path) kwargs[field.name] = role.args.path[field.wire];
    for (const field of binding.kwargs.query) if (field.wire in role.args.query) kwargs[field.name] = role.args.query[field.wire];
    const credentials = (ctx as OwnedRunContext).loadSpec("python").credentials ?? { api_key: "bench-l4" };
    const server = await ctx.server();
    const script = join(ctx.scratch, "l4_probe.py");
    writeFileSync(script, PROBE);
    const config = JSON.stringify({ module: pkg.module, clientClass: pkg.clientClass, baseUrl: server.url, credentials, path: binding.path, kwargs, calls: CALLS });
    const runMode = async (mode: "blocked" | "untraced" | "traced") => {
      const extra = mode === "blocked" ? [] : [OTEL_SDK];
      const base = pythonCommand(ctx, extra);
      const env = { ...NO_EGRESS, PYTHONPATH: pkg.importRoot, PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" };
      // Offline only: the run keeps the refusing proxies, so uv works from its own cache (a missing
      // package makes the row unknown, never a download with the SDK's egress open).
      const done = await runProcess("uv", [...base.slice(0, 1), "--offline", ...base.slice(1), script, config, mode], { env, timeoutMs: 180_000 });
      const line = done.stdout.split("\n").find((text) => text.startsWith("BENCH-L4 "));
      return line ? (JSON.parse(line.slice("BENCH-L4 ".length)) as { ok: boolean; error?: string; perCallMs?: number; spans?: Array<{ name: string; attributes: Record<string, string> }> }) : { ok: false, error: `the probe did not run: ${(done.stderr || done.stdout).split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 200)}` };
    };
    await server.load({ steps: [{ match: role.match, respond: [role.ok()] }] });
    const blocked = await runMode("blocked");
    const untraced = await runMode("untraced");
    const before = server.exchanges().length;
    const traced = await runMode("traced");
    const tracedWire = server.exchanges().slice(before);
    if (!untraced.ok && !traced.ok) return ctx.unknown(`the SDK could not be run with ${OTEL_SDK}: ${untraced.error ?? traced.error}`, evidence);
    const spans = traced.spans ?? [];
    const http = spans.filter((span) => Object.keys(span.attributes).some((key) => /^http\.(request\.method|response\.status_code|status_code|method)$/.test(key)));
    const propagated = tracedWire.some((exchange) => requestHeader(exchange, "traceparent") !== undefined);
    evidence.push({ kind: "result", summary: `OpenTelemetry blocked: ${blocked.ok ? `calls work (${blocked.perCallMs?.toFixed(2)} ms each)` : blocked.error}; API without a provider: ${untraced.ok ? `${untraced.perCallMs?.toFixed(2)} ms each` : untraced.error}; with an exporter: ${spans.length} spans (${spans.map((span) => span.name).join(", ") || "none"}), ${http.length} with HTTP attributes, traceparent ${propagated ? "sent" : "not sent"}` });
    if (!spans.length) return ctx.fail("with an OpenTelemetry provider configured, an SDK call makes no span", evidence);
    const gaps: string[] = [];
    if (spans.length !== 1) gaps.push(`one call makes ${spans.length} spans`);
    if (!http.length) gaps.push("the span has no HTTP semantic-convention attributes");
    if (!propagated) gaps.push("the request carries no traceparent header");
    if (!blocked.ok) gaps.push(`the SDK does not work without OpenTelemetry (${blocked.error})`);
    else if (untraced.ok && untraced.perCallMs !== undefined && blocked.perCallMs !== undefined && untraced.perCallMs - blocked.perCallMs > Math.max(1, blocked.perCallMs * 0.25)) gaps.push(`with no provider a call costs ${(untraced.perCallMs - blocked.perCallMs).toFixed(2)} ms more`);
    if (gaps.length) return ctx.partial(`an SDK call makes a span; ${gaps.join("; ")}`, evidence);
    return ctx.pass("one span per call with HTTP attributes and traceparent, optional, and near-zero cost without a provider", evidence);
  },
  redFixtures: [
    {
      id: "tracing-module-unused",
      describe: "the package imports OpenTelemetry but never starts a span",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        return fx.mutate(
          base,
          writeFile("src/harbor/_tracing.py", '"""Tracing hooks (bench red fixture: imported, never used)."""\n\ntry:\n    from opentelemetry import trace as _trace  # noqa: F401\nexcept ImportError:\n    _trace = None\n', "a tracing module that makes no span"),
          writeFile("src/harbor/__init__.py", `${init}\nfrom . import _tracing as _tracing  # bench red fixture\n`, "import it"),
        );
      },
    },
  ],
});
