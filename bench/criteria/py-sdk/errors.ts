// py-sdk error rows: E1 (buyer-first) str(exc) says what went wrong; E2 one base class, status
// subclasses, a connection class with timeout under it, the fields users log, chained causes and no SDK
// bug relabeled as an API error. Each status, fault and body is scripted on the recording server; the
// probe adapter reports the exception's class chain, str(), repr() and attributes.
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { credentialCandidates } from "../../facts/credential-env.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { pyBinding, pyPackage, pyWorker, runProbe, type PyReport } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

/** Says nothing: empty, a bare number, or only the class name. */
function silent(report: PyReport | undefined): boolean {
  const text = (report?.str ?? "").trim();
  return text === "" || /^-?\d+$/.test(text) || text === report?.name;
}

export const e1 = defineCriterion({
  id: "py-sdk/E1",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_base_client.py", 485, "Error code: 404 - <message>"),
    ref.stripe("stripe/_error.py", 58, "__str__ gives Request {id}: {msg}"),
    ref.botocore("botocore/exceptions.py", 524, "template with code, operation and message"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!callRole(ctx)) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const probes = { "probe:call": { kind: "call" as const, binding } };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];

    const notFound = role.error(404, { requestId: "req_e1_404" });
    // The server's own words: every string leaf of the error body (the request id aside).
    const leaves: string[] = [];
    const collect = (node: unknown): void => {
      if (typeof node === "string" && node.length >= 3 && node !== "req_e1_404") leaves.push(node);
      else if (node && typeof node === "object") for (const value of Object.values(node as Record<string, unknown>)) collect(value);
    };
    collect((notFound.body as { json?: unknown } | undefined)?.json);
    const missing = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [notFound] }] }, options: { maxRetries: 0 } });
    if (!missing.report) return ctx.unknown(`the probe did not run: ${missing.failure}`);
    if (missing.report.ok) return ctx.fail("a 404 did not raise", evidence);
    const text = missing.report.str ?? "";
    evidence.push({ kind: "result", summary: `404: ${missing.report.name}: ${JSON.stringify(text.slice(0, 160))}` });
    if (!text.includes("404")) problems.push("str() of a 404 does not carry the status");
    if (leaves.length && !leaves.some((leaf) => text.includes(leaf))) problems.push(`str() of a 404 carries none of the server's text (${leaves.slice(0, 3).join(", ")})`);
    if (!text.includes("req_e1_404")) problems.push("str() of a 404 does not carry the request id");
    if (problems.length) return ctx.fail(problems.join("; "), evidence);

    const partials: string[] = [];
    const hang = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, fault: { kind: "hang", ms: 5_000 }, faultOn: [0, 1, 2], respond: [role.ok()] }] }, options: { maxRetries: 0, timeoutMs: 300 } });
    evidence.push({ kind: "result", summary: `timeout: ${hang.report?.ok ? "no error" : `${hang.report?.name}: ${JSON.stringify((hang.report?.str ?? "").slice(0, 120))}`}` });
    if (!hang.report || hang.report.ok) partials.push("a 300 ms timeout against a hung server did not raise");
    else if (silent(hang.report)) partials.push(`a timeout prints ${JSON.stringify(hang.report.str)}`);

    const names = credentialCandidates(ctx);
    const bare = await pyWorker(ctx, { probes }, { credentials: {}, env: { ...NO_EGRESS, ...Object.fromEntries(names.map((name) => [name, null])) } }).then(
      (client) => ({ client, construct: undefined as string | undefined }),
      (error: unknown) => ({ client: undefined, construct: error instanceof Error ? error.message : String(error) }),
    );
    if (bare.client) {
      const anon = await runProbe(bare.client, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, options: { maxRetries: 0 } });
      evidence.push({ kind: "result", summary: `no credential: ${anon.report?.ok ? `no error (${anon.wire.length} requests)` : `${anon.report?.name}: ${JSON.stringify((anon.report?.str ?? "").slice(0, 160))}`}` });
      if (anon.report && !anon.report.ok && silent(anon.report)) partials.push(`a missing credential prints ${JSON.stringify(anon.report.str)}`);
    } else {
      const message = bare.construct ?? "";
      evidence.push({ kind: "result", summary: `no credential: construction raises: ${message.slice(0, 160)}` });
      if (/:\s*-?\d*\s*$/.test(message)) partials.push("a missing credential raises with no text");
    }
    void pyPackage;

    if (partials.length) return ctx.partial(`a 404 reads ${JSON.stringify(text.slice(0, 80))}; ${partials.join("; ")}`, evidence);
    return ctx.pass(`a 404 reads ${JSON.stringify(text.slice(0, 100))}; timeouts and a missing credential say what happened`, evidence);
  },
  redFixtures: [
    {
      id: "status-only",
      describe: "str(error) is only the status number",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_exceptions.py", "message if message is not None else _status_message(status, self.body, request_id)", "message if message is not None else str(status)", "the message is the bare status"));
      },
    },
  ],
});

const STATUSES = [400, 401, 403, 404, 409, 422, 429, 500] as const;
const FIELDS = ["status_code", "headers", "body", "code", "param", "type", "request_id", "message", "request", "response"] as const;
const BUILTIN = new Set(["Exception", "BaseException", "RuntimeError", "ValueError", "TypeError", "OSError", "IOError", "KeyError", "object"]);
const SDK_BUG = new Set(["NameError", "AttributeError", "TypeError", "KeyError", "UnboundLocalError", "ImportError"]);

/** The SDK's own base class of an error: the last class in the chain whose module is inside the package. */
function sdkBase(report: PyReport, pkg: string): string | undefined {
  const chain = report.mro ?? [];
  const modules = report.mroModules ?? [];
  let base: string | undefined;
  chain.forEach((name, index) => {
    if ((modules[index] ?? "").split(".")[0] === pkg && !BUILTIN.has(name)) base = name;
  });
  return base;
}

export const e2 = defineCriterion({
  id: "py-sdk/E2",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_exceptions.py", 34, "OpenAIError > APIError > APIStatusError and APIConnectionError > APITimeoutError"),
    ref.azureGuide("docs/python/implementation.md", 329, "python-errors-use-chaining"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!callRole(ctx)) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown("no python binding or package for the call role");
    const top = pkg.module.split(".")[0]!;
    const probes = { "probe:call": { kind: "call" as const, binding } };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];
    const probe = async (respond: ReturnType<typeof role.error> | "reset" | "hang"): Promise<PyReport | undefined> => {
      const step =
        respond === "reset"
          ? { match: role.match, fault: { kind: "reset" as const }, faultOn: [0, 1, 2], respond: [role.ok()] }
          : respond === "hang"
            ? { match: role.match, fault: { kind: "hang" as const, ms: 5_000 }, faultOn: [0, 1, 2], respond: [role.ok()] }
            : { match: role.match, respond: [respond] };
      const { report } = await runProbe(worker, "probe:call", role.args, { script: { steps: [step] }, options: { maxRetries: 0, ...(respond === "hang" ? { timeoutMs: 300 } : {}) } });
      return report;
    };

    const fallback = await probe(role.error(418, { requestId: "req_418" }));
    const base = fallback && !fallback.ok ? sdkBase(fallback, top) : undefined;
    evidence.push({ kind: "result", summary: `418 -> ${fallback?.ok ? "no error" : `${fallback?.name} (chain ${(fallback?.mro ?? []).join(" < ")})`}` });
    if (!base) return ctx.fail(`an unknown status (418) raises ${fallback?.name ?? "nothing"}, not a class of the SDK`, evidence);

    const wrong: string[] = [];
    const classes = new Map<number, string>();
    let sample: PyReport | undefined;
    for (const status of STATUSES) {
      const report = await probe(role.error(status, { requestId: `req_${status}`, retryAfterS: 0 }));
      evidence.push({ kind: "result", summary: `${status} -> ${report?.ok ? "no error" : `${report?.name} (chain ${(report?.mro ?? []).join(" < ")})`}` });
      if (!report || report.ok) wrong.push(`${status}: no error`);
      else if (report.name === base) wrong.push(`${status}: only the base ${base}`);
      else if (!(report.mro ?? []).includes(base)) wrong.push(`${status}: ${report.name} is not a ${base}`);
      else classes.set(status, report.name!);
      if (status === 404) sample = report;
    }
    const byClass = new Map<string, number[]>();
    for (const [status, name] of classes) byClass.set(name, [...(byClass.get(name) ?? []), status]);
    for (const [name, statuses] of byClass) if (statuses.length > 1) wrong.push(`${statuses.join(" and ")} share ${name}`);
    if (wrong.length) return ctx.fail(`status classes: ${wrong.join("; ")}`, evidence);

    const gaps: string[] = [];
    const reset = await probe("reset");
    const hang = await probe("hang");
    evidence.push({ kind: "result", summary: `reset -> ${reset?.name ?? "?"} (chain ${(reset?.mro ?? []).join(" < ")}); timeout -> ${hang?.name ?? "?"} (chain ${(hang?.mro ?? []).join(" < ")})` });
    const connection = reset && !reset.ok && (reset.mro ?? []).includes(base) && reset.name !== base ? reset.name : undefined;
    if (!connection) gaps.push(`a reset connection raises ${reset?.name ?? "nothing"}, not a typed ${base} subclass`);
    if (!hang || hang.ok || !(hang.mro ?? []).includes(base)) gaps.push(`a timeout raises ${hang?.name ?? "nothing"}, not a ${base}`);
    else if (connection && !(hang.mro ?? []).includes(connection)) gaps.push(`the timeout class ${hang.name} is not a subclass of ${connection}`);
    if (reset && !reset.ok && !reset.cause) gaps.push("the connection error does not chain its cause");

    const present = FIELDS.filter((field) => sample?.attrs && field in sample.attrs);
    const absent = FIELDS.filter((field) => !present.includes(field));
    evidence.push({ kind: "result", summary: `404 fields present: ${present.join(", ")}; absent: ${absent.join(", ") || "none"}` });
    if (absent.length) gaps.push(`the error has no ${absent.join(", ")}`);

    // An event-stream body on a JSON operation: parsed, or a decode error whose cause is not an SDK bug.
    const sse = await probe({ status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: [{ data: JSON.stringify({ a: 1 }) }] } });
    const bug = sse && !sse.ok && (SDK_BUG.has(sse.name ?? "") || SDK_BUG.has(sse.cause ?? ""));
    evidence.push({ kind: "result", summary: `event-stream body on a JSON call: ${sse?.ok ? "parsed" : `${sse?.name} (cause ${sse?.cause ?? "none"})`}` });
    if (bug) gaps.push(`an event-stream body raises ${sse!.name} caused by ${sse!.cause}, an SDK bug relabeled`);

    if (gaps.length) return ctx.partial(`8 statuses map to distinct ${base} subclasses; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`8 statuses map to distinct ${base} subclasses, ${connection} with ${hang?.name} under it, every field present, causes chained`, evidence);
  },
  redFixtures: [
    {
      id: "404-is-the-base",
      describe: "a 404 no longer maps to its own class",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_exceptions.py", "    if status == 404:\n", "    if status == -404:\n", "404 falls through to the base error"));
      },
    },
  ],
});
