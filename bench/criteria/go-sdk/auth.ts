// go-sdk auth rows (security). A1: the credential comes from an option or a product-named env var,
// the option wins, and the base URL env var is read. A2: each operation sends exactly the scheme its
// requirement names, and a public operation sends none. A3: a credential func is asked again on each
// attempt, so a rotated token reaches the retry. A4: when the API declares signed webhooks, the Go
// SDK ships a verifier. Credentials are canaries; the wire is the oracle.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Exchange } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext, type VerdictDraft } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { specWebhookEvents } from "../../core/spec.js";
import { readIr, synth } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, wireCarries } from "../../core/wire.js";
import { errorRole } from "./errors.js";
import { ref } from "./refs.js";
import { goCall, goRun } from "./gocall.js";
import { apiModel, type ApiAuthOperation, type ApiAuthScheme } from "./apimodel.js";
import { goBindingFor, goBindings, goMissing, goModule, goProbe, goReady, opsScript, probeArgs, type GoReady } from "./support.js";
import { parseOperationKey } from "../../../src/match/key.js";

function brand(subject: { manifest?: { api: { name?: string } } }): string | undefined {
  return subject.manifest?.api.name?.split(/[^A-Za-z0-9]+/).find(Boolean)?.toUpperCase();
}

/**
 * The credential and base URL env vars a package reads: os.Getenv or os.LookupEnv of a string literal,
 * or of a constant of the package, named for a key or token (or for a base URL).
 */
function envReads(ready: GoReady): { credential?: string; baseUrl?: string } {
  const names: string[] = [];
  const consts = new Map(ready.scan.decls.filter((decl) => decl.kind === "const" && decl.value && /^"[A-Z][A-Z0-9_]*"$/.test(decl.value)).map((decl) => [decl.name, decl.value!.slice(1, -1)]));
  let files: string[] = [];
  try {
    files = readdirSync(ready.mod.pkgDir).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"));
  } catch {
    files = [];
  }
  for (const file of files) {
    const text = readFileSync(join(ready.mod.pkgDir, file), "utf8");
    for (const match of text.matchAll(/os\.(?:Getenv|LookupEnv)\(\s*(?:"([A-Z][A-Z0-9_]*)"|([A-Za-z_]\w*))\s*\)/g)) {
      const name = match[1] ?? consts.get(match[2] ?? "");
      if (name) names.push(name);
    }
  }
  const credential = names.find((name) => /(API_?KEY|TOKEN|SECRET|_KEY)$/.test(name));
  const baseUrl = names.find((name) => /(BASE_?URL|API_?URL|ENDPOINT)$/.test(name));
  return { ...(credential ? { credential } : {}), ...(baseUrl ? { baseUrl } : {}) };
}

// v2: runs through the bench Go driver, and applies to every subject whose API takes a credential: the
// env var names come from the manifest, else from the os.Getenv calls of the package. An SDK that reads
// no credential env var is measured (the explicit credential half alone: partial), not not-applicable.
export const a1 = defineCriterion({
  id: "go-sdk/A1",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("client.go", 34, "DefaultClientOptions reads ANTHROPIC_API_KEY, then ANTHROPIC_BASE_URL (69)")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    if (!errorRole(ctx)) return { na: "the API has no get or list operation to call" };
    if (ctx.subject.manifest?.env.go?.credential) return true;
    const ir = readIr(ctx.subject.root) as unknown as IrAuth | undefined;
    if (ir) return ir.authSchemes && Object.keys(ir.authSchemes).length ? true : { na: "the API declares no security scheme, so there is no credential to read" };
    return ctx.subject.hosts?.go?.credentials && Object.keys(ctx.subject.hosts.go.credentials).length ? true : { na: "the API takes no credential" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const read = envReads(ready);
    const env = { ...read, ...(ctx.subject.manifest?.env.go ?? {}) } as { credential?: string; baseUrl?: string };
    const credEnv = env.credential;
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const evidence: EvidenceRef[] = [];
    if (!credEnv) {
      const explicit = await goCall(ctx, ready, role.opKey, role.args, "call", { script, client: { apiKey: "bench-canary-a1-explicit", maxRetries: 0 } });
      const on = explicit.wire.some((exchange) => wireCarries(exchange, "bench-canary-a1-explicit"));
      evidence.push({ kind: "wire", summary: `explicit credential: ${explicit.wire.map(describeRequest).join(" | ") || "no request"}, canary on the wire ${on}` });
      evidence.push({ kind: "text", summary: "no credential env var: the manifest names none and the package calls os.Getenv or os.LookupEnv on no key or token name" });
      if (!on) return ctx.fail("an explicit credential does not reach the wire, and the SDK reads no credential env var", evidence);
      return ctx.partial("an explicit credential reaches the wire, but the SDK reads no credential env var (and no base URL env var)", evidence);
    }
    const fromEnv = await goCall(ctx, ready, role.opKey, role.args, "call", { script, client: { apiKey: null, env: { [credEnv]: "bench-canary-a1-env" }, maxRetries: 0 } });
    const envOnWire = fromEnv.wire.some((exchange) => wireCarries(exchange, "bench-canary-a1-env"));
    evidence.push({ kind: "wire", summary: `${credEnv}=<canary>, no option: ${fromEnv.wire.map(describeRequest).join(" | ") || "no request"}, canary on the wire ${envOnWire}` });
    if (!envOnWire) return ctx.fail(`${credEnv} does not put the credential on the wire`, evidence);
    const both = await goCall(ctx, ready, role.opKey, role.args, "call", { script, client: { apiKey: "bench-canary-a1-explicit", env: { [credEnv]: "bench-canary-a1-env" }, maxRetries: 0 } });
    const explicitWins = both.wire.some((exchange) => wireCarries(exchange, "bench-canary-a1-explicit")) && !both.wire.some((exchange) => wireCarries(exchange, "bench-canary-a1-env"));
    evidence.push({ kind: "wire", summary: `option and env both set: the option ${explicitWins ? "wins" : "does not win"}` });
    if (!explicitWins) return ctx.fail(`an explicit credential does not beat ${credEnv}`, evidence);
    const problems: string[] = [];
    const prefix = brand(ctx.subject);
    if (prefix && !credEnv.startsWith(`${prefix}_`)) problems.push(`${credEnv} is not named after the product (${prefix}_...)`);
    if (env.baseUrl) {
      const server = await ctx.server();
      server.load(script);
      const before = server.exchanges().length;
      const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "base-env", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), noBaseUrl: true, apiKey: "bench-canary-a1-base", maxRetries: 0, env: { [env.baseUrl]: server.url } }]);
      const reached = server.exchanges().length - before;
      evidence.push({ kind: "wire", summary: `${env.baseUrl}=<recording server>, no base URL option: ${reached} requests reached it${probed.error ? ` (${probed.error})` : ""}` });
      if (!probed.results) return ctx.unknown(probed.error ?? "the probe did not run", evidence);
      if (reached === 0) problems.push(`${env.baseUrl} is not read`);
    } else problems.push("no base URL env var");
    const docs = [join(goModule(ctx.subject)!.dir, "README.md"), join(ctx.subject.root, "README.md")].filter(existsSync).map((path) => readFileSync(path, "utf8")).join("\n");
    if (!docs.includes(credEnv)) problems.push(`the README does not name ${credEnv}`);
    if (problems.length) return ctx.partial(`${credEnv} is read and an explicit key wins, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`${credEnv} and ${env.baseUrl} are read, the option beats the env var, and the README names them`, evidence);
  }),
  redFixtures: [
    {
      id: "env-not-read",
      describe: "NewClient never reads the credential env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/client.go", "\tfor _, name := range names {\n\t\tif name != \"\" {\n", "\tfor _, name := range names {\n\t\tif name == constants.CredentialEnv {\n\t\t\tenv[name] = os.Getenv(\"BENCH_UNREAD_KEY\")\n\t\t\tcontinue\n\t\t}\n\t\tif name != \"\" {\n", "read an env var nobody sets"));
      },
    },
  ],
});

interface IrAuth {
  authSchemes?: Record<string, { kind: string; in: string; name: string }>;
  resources: Array<{ operations: Array<{ id: string; method: string; path: string; authRequirements?: Array<{ schemes: Array<{ name: string }> }> }> }>;
}

/** Where a credential sits in a request, for one declared scheme. */
function carriedAs(exchange: Exchange, scheme: ApiAuthScheme, credential: string): boolean {
  const headers = exchange.request.headers;
  if (scheme.kind === "bearer") return headers.some(([name, value]) => name === "authorization" && /^bearer /i.test(value) && value.includes(credential));
  if (scheme.kind === "basic") return headers.some(([name, value]) => name === "authorization" && /^basic /i.test(value) && Buffer.from(value.slice(6), "base64").toString("utf8").includes(credential));
  if (scheme.in === "query") return Boolean(new URLSearchParams(exchange.request.query).get(scheme.name)?.includes(credential));
  if (scheme.in === "cookie") return headers.some(([name, value]) => name === "cookie" && value.includes(`${scheme.name}=`) && value.includes(credential));
  return headers.some(([name, value]) => name === scheme.name.toLowerCase() && value.includes(credential));
}

/** Whether the package's own (non-test) source has code that writes this scheme. */
function writesScheme(ready: GoReady, scheme: ApiAuthScheme): boolean {
  const needle = scheme.kind === "basic" ? /SetBasicAuth\(|"Basic "/ : scheme.kind === "bearer" ? /"Bearer "|SetBearer|oauth2\./ : new RegExp(`"${scheme.name.replace(/[.*+?^${}()|[\]\\]/g, "\\export const a2 = defineCriterion({")}"`, "i");
  return ready.scan.files.filter((file) => !file.test).some((file) => {
    const path = join(ready.mod.pkgDir, file.name);
    return existsSync(path) && needle.test(readFileSync(path, "utf8"));
  });
}

/**
 * A2 on a subject built with one credential: every bound operation is called with a canary key. A
 * public operation must not carry it; any other must carry it as one of the schemes its requirement
 * allows. A scheme of the spec the calls never used is looked for in the package source: none of its
 * code writes it (the scheme cannot work), or bench did not drive it (unknown).
 */
async function oneCredential(ctx: RunContext, schemes: Record<string, ApiAuthScheme>, ops: ApiAuthOperation[]): Promise<VerdictDraft> {
  const ready = await goReady(ctx);
  if ("unknown" in ready) return ctx.unknown(ready.unknown);
  const names = Object.keys(schemes);
  const canary = "bench-canary-a2-key";
  const wrong: string[] = [];
  const used = new Set<string>();
  const required = new Set<string>();
  let checked = 0;
  for (const { key, binding } of goBindings(ctx.subject).slice(0, 40)) {
    const parsed = parseOperationKey(key.split("#")[0]!);
    const op = ops.find((candidate) => candidate.method.toUpperCase() === parsed?.method && candidate.path === parsed?.path);
    if (!op) continue;
    const path = Object.fromEntries(binding.pathArgs.map((arg) => [arg.wire, arg.scalar === "string" ? `${arg.wire}_1` : 1]));
    const result = await goCall(ctx, ready, key, { path }, "call", { script: { steps: opsScript(ctx.subject) }, client: { apiKey: canary, maxRetries: 0 }, binding });
    const exchange = result.wire[0];
    if (!exchange) {
      wrong.push(`${key}: no request (${result.outcome.kind === "error" ? result.outcome.error.message.slice(0, 80) : "?"})`);
      continue;
    }
    checked += 1;
    const alternatives = op.authRequirements ?? [];
    const allowed = [...new Set(alternatives.flatMap((alternative) => alternative.schemes.map((scheme) => scheme.name)))].filter((name) => schemes[name]);
    for (const name of allowed) required.add(name);
    const sentAs = names.filter((name) => carriedAs(exchange, schemes[name]!, canary));
    for (const name of sentAs) used.add(name);
    if (alternatives.length === 0 || allowed.length === 0) {
      if (wireCarries(exchange, canary)) wrong.push(`${key} is public but carries the credential`);
    } else if (!sentAs.some((name) => allowed.includes(name))) wrong.push(`${key}: the credential is not sent as ${allowed.join(" or ")}${wireCarries(exchange, canary) ? "" : " (it is not sent at all)"}`);
  }
  const unused = [...required].filter((name) => !used.has(name));
  const absent = unused.filter((name) => !writesScheme(ready, schemes[name]!));
  const undriven = unused.filter((name) => !absent.includes(name));
  const evidence: EvidenceRef[] = [{ kind: "wire", summary: `${checked} operations called with one canary credential; the spec declares ${names.join(", ")}; sent as ${[...used].join(", ") || "none"}; ${wrong.length} wrong` }];
  for (const line of wrong.slice(0, 6)) evidence.push({ kind: "wire", summary: line });
  if (absent.length) evidence.push({ kind: "file", summary: `no non-test file of the package writes ${absent.map((name) => `${name} (${schemes[name]!.kind})`).join(", ")}` });
  if (checked === 0) return ctx.unknown("no operation reached the wire", evidence);
  if (wrong.length) return ctx.fail(`${wrong.length} operations send the wrong credential: ${wrong.slice(0, 3).join("; ")}`, evidence);
  if (absent.length) return ctx.partial(`${checked} operations send ${[...used].join(", ")} as declared, but ${absent.length} of ${required.size} schemes of the spec cannot be used: ${absent.map((name) => `${name} (${schemes[name]!.kind}; no code of the package writes it)`).join(", ")}`, evidence);
  if (undriven.length) return ctx.unknown(`${checked} operations send ${[...used].join(", ")} as declared; bench drove one credential and did not drive ${undriven.join(", ")}`, evidence);
  return ctx.pass(`${checked} operations each send the credential as a scheme their requirement names (${[...used].join(", ")}), public ones none`, evidence);
}

// v3: the schemes and requirements are those of the API model (apimodel.ts), so on an exemplar they
// are the pinned spec's; v2 looked only for ir.json and said unknown on every exemplar. A subject
// without a kit model takes one credential through its own constructor and is driven through the bench
// Go driver (oneCredential); a kit is driven through the wirekit Go host with one canary per scheme, as before.
export const a2 = defineCriterion({
  id: "go-sdk/A2",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azure("sdk/azcore/runtime/policy_bearer_token.go", undefined, "Azure introduction.md:464 MUST support all authentication techniques the service supports")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const ir = apiModel(ctx) as unknown as IrAuth | undefined;
    // An exemplar's schemes are its pinned spec's (apimodel.ts); one that pins none runs and says unknown.
    if (!ir) return ctx.subject.kind === "exemplar" ? true : { na: "the subject carries no API model to read the security schemes from" };
    if (!ir.authSchemes || Object.keys(ir.authSchemes).length === 0) return { na: "the spec declares no security scheme (A1 scores the credential that is then sent)" };
    return true;
  },
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const api = apiModel(ctx);
    if (!api) return ctx.unknown("the subject pins no API spec or model, so its security schemes and per-operation requirements cannot be listed (pin the exemplar's spec to measure this row)");
    // A subject without a kit model is not built by the wirekit Go host (it takes one credential through
    // its own constructor): it is driven through the bench Go driver with that one credential.
    if (api.source === "spec") return oneCredential(ctx, api.authSchemes ?? {}, api.resources.flatMap((resource) => resource.operations) as unknown as ApiAuthOperation[]);
    const ir = readIr(ctx.subject.root) as unknown as IrAuth;
    const full = readIr(ctx.subject.root)!;
    const schemes = ir.authSchemes!;
    const names = Object.keys(schemes);
    const canary = (name: string) => `bench-canary-a2-${name.replace(/[^a-z0-9]/gi, "")}`;
    const credentials: Record<string, string> = names.length === 1 ? { apiKey: canary(names[0]!) } : Object.fromEntries(names.map((name) => [name, canary(name)]));
    const worker = await ctx.worker("go", { credentials });
    const ops = ir.resources.flatMap((resource) => resource.operations);
    const fullOps = full.resources.flatMap((resource) => resource.operations);
    const evidence: EvidenceRef[] = [];
    const wrong: string[] = [];
    let checked = 0;
    for (const { key, binding } of goBindings(ctx.subject).slice(0, 40)) {
      const parsed = parseOperationKey(key.split("#")[0]!);
      const op = ops.find((candidate) => candidate.method.toUpperCase() === parsed?.method && candidate.path === parsed?.path);
      const fullOp = fullOps.find((candidate) => candidate.method.toUpperCase() === parsed?.method && candidate.path === parsed?.path);
      if (!op || !fullOp) continue;
      const args = { path: Object.fromEntries(binding.pathArgs.map((arg) => [arg.wire, arg.scalar === "string" ? `${arg.wire}_1` : 1])), query: {}, headers: {}, cookies: {}, ...(binding.body && fullOp.body ? { body: synth(fullOp.body, full.schemas) } : {}) };
      const result = await worker.call(key, args, "call", { script: { steps: opsScript(ctx.subject) }, options: { maxRetries: 0 } });
      const exchange: Exchange | undefined = result.wire[0];
      if (!exchange) {
        wrong.push(`${key}: no request (${result.outcome.kind === "error" ? result.outcome.error.message.slice(0, 80) : "?"})`);
        continue;
      }
      checked += 1;
      const requirement = op.authRequirements ?? [];
      const allowed = requirement.length === 0 ? [] : requirement[0]!.schemes.map((scheme) => scheme.name);
      const sent = names.filter((name) => wireCarries(exchange, canary(name)));
      for (const name of allowed) {
        const scheme = schemes[name]!;
        const place = scheme.kind === "bearer" || scheme.kind === "basic" ? "authorization" : scheme.name.toLowerCase();
        const at =
          scheme.in === "query"
            ? new URLSearchParams(exchange.request.query).get(scheme.name)?.includes(canary(name))
            : scheme.in === "cookie"
              ? exchange.request.headers.some(([header, value]) => header === "cookie" && value.includes(`${scheme.name}=${canary(name)}`))
              : exchange.request.headers.some(([header, value]) => header === place && value.includes(canary(name)));
        if (!at) wrong.push(`${key}: ${name} is not sent in its declared ${scheme.in} ${scheme.name}`);
      }
      const extra = sent.filter((name) => !allowed.includes(name));
      if (requirement.length === 0 && sent.length) wrong.push(`${key} is public but carries ${sent.join(", ")}`);
      else if (extra.length && requirement.length) wrong.push(`${key} also carries ${extra.join(", ")}`);
    }
    evidence.push({ kind: "wire", summary: `${checked} operations called with a canary per scheme (${names.join(", ")}); ${wrong.length} wrong` });
    for (const line of wrong.slice(0, 6)) evidence.push({ kind: "wire", summary: line });
    if (checked === 0) return ctx.unknown("no operation reached the wire", evidence);
    if (wrong.length) return ctx.fail(`${wrong.length} operations send the wrong credential: ${wrong.slice(0, 3).join("; ")}`, evidence);
    return ctx.pass(`${checked} operations each send exactly the scheme their requirement names (${names.join(", ")}), public ones none`, evidence);
  },
  redFixtures: [
    {
      id: "bearer-in-wrong-header",
      describe: "the bearer scheme is sent in a header the spec never named",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/auth.go", 'req.Header.Set("Authorization", "Bearer "+value)', 'req.Header.Set("X-Bench-Auth", "Bearer "+value)', "send the bearer token in X-Bench-Auth"));
      },
    },
  ],
});

export const a3 = defineCriterion({
  id: "go-sdk/A3",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("github/github.go", 487, "WithTokenSource(tokenSource oauth2.TokenSource)")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const server = await ctx.server();
    server.load({ steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 0 }), role.ok()] }] });
    const before = server.exchanges().length;
    const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "rotate", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, keyFunc: ["bench-rotated-1", "bench-rotated-2", "bench-rotated-3"] }]);
    if (!probed.results) return ctx.unknown(probed.error ?? "the probe did not run");
    const result = probed.results[0]!;
    // Only a missing credential-func option is the subject's gap; any other setup problem is bench's.
    if (result.setup) return /credential func/.test(result.setup) ? ctx.fail(`there is no pluggable credential source: ${result.setup}`) : ctx.unknown(`the probe could not build the client: ${result.setup}`);
    const wire = server.exchanges().slice(before);
    const tokens = wire.map((exchange) => ["bench-rotated-1", "bench-rotated-2", "bench-rotated-3"].find((token) => wireCarries(exchange, token)) ?? "none");
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `credential func, 503 then success: ${wire.length} attempts carrying ${tokens.join(", ")}` }];
    if (wire.length < 2) return ctx.unknown("the call was not retried, so a per-attempt credential cannot be observed", evidence);
    if (tokens[0] === "none") return ctx.fail("the credential func's token is not sent", evidence);
    if (tokens[1] === tokens[0]) return ctx.fail("the credential func is read once; the retry reuses the first token", evidence);
    return ctx.pass(`a credential func is asked on each attempt: ${tokens.join(" then ")}`, evidence);
  },
  redFixtures: [
    {
      id: "token-read-once",
      describe: "the credential func is asked on the first attempt only",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile(
            "go/internal/runtime/auth.go",
            "func (c *Client) primary(ctx context.Context, cfg *config) (string, error) {\n\tif cfg.apiKeyFunc != nil {\n\t\treturn cfg.apiKeyFunc(ctx)\n\t}",
            "var benchFirstKey string\n\nfunc (c *Client) primary(ctx context.Context, cfg *config) (string, error) {\n\tif cfg.apiKeyFunc != nil {\n\t\tif benchFirstKey == \"\" {\n\t\t\tkey, err := cfg.apiKeyFunc(ctx)\n\t\t\tif err != nil {\n\t\t\t\treturn \"\", err\n\t\t\t}\n\t\t\tbenchFirstKey = key\n\t\t}\n\t\treturn benchFirstKey, nil\n\t}",
            "reuse the first attempt's credential",
          ),
        );
      },
    },
  ],
});

// v2: whether the API sends webhooks is the spec, read by bench (ctx.spec(), AUTHORING rule 10), not
// the subject's ir.json. v1 read the subject's model, so every exemplar (no ir.json) and every kit whose
// model names no signature scheme was not-applicable, although OpenAPI has no signature-scheme field:
// the resend kit (37 webhook events, no verifier) escaped the failure ts-sdk/A3 and docs/A2 give it.
// Not-applicable now only when the spec declares no webhooks.
// v3: a verifier is local work on a delivery: it takes the payload and a header, signature or secret (two
// or more of []byte, string, http.Header, *http.Request, io.Reader) and no context.Context. v2 counted
// an API method (resend's DomainsService.Verify(ctx, domainID)) and a model helper (the openai kit's
// WebhookLive...FromString(s)) and said unknown on kits that ship no webhook verifier.
export const a4 = defineCriterion({
  id: "go-sdk/A4",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("webhook/client.go", 64, "ConstructEvent(payload, header, secret), DefaultTolerance 300 s"),
    ref.openai("webhooks/webhook.go", 145, "Unwrap and UnwrapWithTolerance"),
  ],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const model = ctx.spec();
    if (model && specWebhookEvents(model).length === 0) return { na: "the spec declares no webhooks" };
    return true;
  },
  async run(ctx) {
    const model = ctx.spec();
    if (!model) return ctx.unknown("no spec is pinned for this subject, so bench cannot tell whether the API sends webhooks");
    const events = specWebhookEvents(model);
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    // A verifier takes the delivery (bytes or a string payload) and calls no API (no context.Context);
    // an error type's Unwrap() does not count.
    const verifiers = ready.scan.decls.filter(
      (decl) =>
        (decl.kind === "func" || decl.kind === "method") &&
        decl.exported &&
        /webhook|verif|signature|unwrap|constructevent/i.test(decl.name) &&
        (decl.params ?? []).filter((param) => /\[\]byte|^string$|io\.Reader|\*http\.Request|http\.Header/.test(param.type)).length >= 2 &&
        !(decl.params ?? []).some((param) => /context\.Context/.test(param.type)),
    );
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `the spec declares ${events.length} webhook events (${events.slice(0, 3).join(", ")}); exported webhook-like funcs: ${verifiers.map((decl) => decl.name).join(", ") || "none"}` }];
    if (verifiers.length === 0) return ctx.fail(`the spec declares ${events.length} webhook events and the Go SDK ships no verifier`, evidence);
    // Calling a found verifier with signed, tampered and stale deliveries is not built yet: the spec names
    // no signature scheme to sign them with.
    return ctx.unknown(`a verifier-like func exists (${verifiers[0]!.name}); bench does not yet call it with signed vectors`, evidence);
  },
  redFixtures: [
    {
      id: "webhooks-no-verifier",
      describe: "the spec declares a webhook and the Go module ships no verifier",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.copy(base);
        if (!base.specFile) throw new Error("the harbor kit has no spec file");
        const spec = join(fx.scratch, "harbor-with-webhooks.yaml");
        const text = readFileSync(base.specFile, "utf8");
        const webhook = "x-webhooks:\n  order.paid:\n    post:\n      requestBody:\n        content:\n          application/json:\n            schema:\n              type: object\n      responses:\n        '200':\n          description: received\n";
        writeFileSync(spec, `${text.endsWith("\n") ? text : `${text}\n`}${webhook}`);
        return { ...copy, specFile: spec };
      },
    },
  ],
});

export const criteria = [a1, a2, a3, a4];
