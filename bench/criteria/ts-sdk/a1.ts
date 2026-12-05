// ts-sdk/A1 (buyer-first): credentials come from an option or an API-named env var, and a missing key
// fails early with a fix. Read by behavior through the TS host: which env name puts a canary on the
// wire, what construction does with no key at all, and whether a secret-key client refuses to start
// in a browser-like global scope.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WirekitError } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef, Subject } from "../../core/types.js";
import { describeRequest, wireCarries } from "../../core/wire.js";
import { credentialCandidates } from "../../facts/credential-env.js";
import { ref } from "./refs.js";
import { constructPrelude, tsPackage } from "./support.js";

/** The first word of the API name, upper case: "Ledgerline API" gives LEDGERLINE. */
function brandPrefix(ctx: RunContext): string | undefined {
  const name = ctx.subject.manifest?.api.name ?? ctx.subject.manifest?.packages.ts?.name;
  const word = name?.replace(/^@[^/]+\//, "").split(/[^A-Za-z0-9]+/).find(Boolean);
  return word?.toUpperCase();
}

function browserAdapter(scratch: string, subject: Subject): string {
  const path = join(scratch, "browser-adapter.mjs");
  writeFileSync(
    path,
    `// bench: construct the client with browser globals present (window, document), then remove them.
${constructPrelude(subject)}
export function construct(ctx) {
  const hadWindow = "window" in globalThis;
  globalThis.window = globalThis.window ?? { document: {} };
  globalThis.document = globalThis.document ?? {};
  try {
    return benchConstruct(ctx);
  } finally {
    if (!hadWindow) { delete globalThis.window; delete globalThis.document; }
  }
}
`,
  );
  return path;
}

export const a1 = defineCriterion({
  id: "ts-sdk/A1",
  area: "ts-sdk",
  // v2: the browser-globals adapter constructs as the subject is built (constructPrelude), not with
  // new Client({ baseUrl }), so an exemplar with its own construct adapter is judged on its own client.
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  // v4: red fixtures mutate the native runtime of PR 6, or a legacy kit's client module where no native runtime is vendored; run() unchanged.
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/client.ts", 632, "Missing credentials error names the apiKey option and OPENAI_API_KEY"),
    ref.openai("src/client.ts", 636, "browser guard with dangerouslyAllowBrowser"),
    ref.anthropic("src/client.ts", 1042, "browser guard"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!ctx.role("get") && !ctx.role("list")) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const owned = ctx as OwnedRunContext;
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const candidates = credentialCandidates(ctx);
    if (candidates.length === 0) return ctx.fail("no credential env name anywhere in the kit or its manifest");
    const unsetAll = Object.fromEntries(candidates.map((name) => [name, null]));
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const evidence: EvidenceRef[] = [];

    // 1. Which env name reaches the wire, one candidate at a time, with no credential option.
    const worker = await ctx.worker("ts", { credentials: {}, env: { ...unsetAll, [candidates[0]!]: "bench-canary-a1-0" } }).catch(async () => ctx.worker("ts"));
    const reached: string[] = [];
    for (const [index, name] of candidates.entries()) {
      const canary = `bench-canary-a1-${index}`;
      try {
        await worker.load(owned.loadSpec("ts", { credentials: {}, env: { ...unsetAll, [name]: canary } }));
      } catch {
        continue;
      }
      const result = await worker.call(role.opKey, role.args, "call", { script });
      if (result.wire.some((exchange) => wireCarries(exchange, canary))) {
        reached.push(name);
        evidence.push({ kind: "wire", summary: `${name}=<canary> put the canary on ${describeRequest(result.wire[0]!)}` });
      }
    }
    if (reached.length === 0) return ctx.fail(`no env name puts the credential on the wire (tried ${candidates.join(", ")})`, evidence);
    const envName = reached[0]!;
    const prefix = brandPrefix(ctx);
    if (prefix && !envName.startsWith(prefix)) return ctx.fail(`the credential env ${envName} is not named after the API (${prefix}_...)`, evidence);

    // 2. No option, no env: construction should throw and name the env var.
    let early = false;
    let late = false;
    let note = "";
    try {
      await worker.load(owned.loadSpec("ts", { credentials: {}, env: unsetAll }));
      const result = await worker.call(role.opKey, role.args, "call", { script });
      if (result.outcome.kind === "error" && result.wire.length === 0) {
        late = result.outcome.error.message.includes(envName);
        note = `construction succeeds; the call fails before sending with ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 160)}`;
      } else {
        note = `with no key the call went out (${result.wire.length} requests) and gave ${result.outcome.kind}`;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      early = error instanceof WirekitError && error.code === "load-failed" && message.includes(envName);
      note = `construction throws: ${message.slice(0, 200)}`;
    }
    evidence.push({ kind: "result", summary: note });

    // 3. A browser-like global scope: a secret-key client should refuse to start unless opted in.
    const pkg = tsPackage(ctx.subject);
    let guarded: boolean | undefined;
    if (pkg) {
      try {
        await worker.load(owned.loadSpec("ts", { credentials: { apiKey: "bench-canary-a1-browser" }, adapter: browserAdapter(ctx.scratch, ctx.subject) }));
        guarded = false;
      } catch {
        guarded = true;
      }
      evidence.push({ kind: "result", summary: guarded ? "construction with browser globals is refused" : "construction with browser globals succeeds (no browser guard)" });
    }

    if (!early && !late) return ctx.fail(`a missing key does not fail early with ${envName}: ${note}`, evidence);
    if (!early) return ctx.partial(`${envName} is read, but a missing key fails only at call time, not at construction`, evidence);
    if (guarded === false) return ctx.partial(`${envName} is read and a missing key fails at construction, but there is no browser guard`, evidence);
    return ctx.pass(`${envName} is read, a missing key fails at construction naming it, browser use is refused`, evidence);
  },
  redFixtures: [
    {
      id: "no-env-read",
      describe: "the SDK never reads its credential env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        // A native kit (PR 6) reads credentials in its vendored runtime; a legacy kit in its one client module.
        if (!existsSync(join(base.root, "dist/sdk/core/auth.mjs"))) return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "envValue(API_KEY_ENV)", "undefined", "do not read the credential env var"));
        return fx.mutate(base, replaceInFile("dist/sdk/core/auth.mjs", "const env = envValue(constants.extraCredentialEnv[scheme.id] ?? scheme.env) ?? (constants.extraCredentialEnv[scheme.id] ? envValue(scheme.env) : undefined);", "const env = undefined;", "do not read the credential env var"));
      },
    },
    {
      id: "unauthenticated-send",
      describe: "with no key the SDK sends the request without a credential instead of failing",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        if (!existsSync(join(base.root, "dist/sdk/core/auth.mjs"))) {
          return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", /throw new AuthProviderError\(`authentication required;[^`]*`\);/, "return;", "send without a credential when none is configured"));
        }
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/auth.mjs", "throw this.missing(alternatives[0]);", "return placed;", "send without a credential when none is configured"),
          replaceInFile("dist/sdk/core/auth.mjs", "        throw this.missing();\n", "        return;\n", "construct without a credential when none is configured"),
        );
      },
    },
  ],
});
