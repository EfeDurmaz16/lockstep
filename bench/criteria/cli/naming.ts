// cli naming rows. NAM-3 (buyer-first): path params are positional args in path order, and the flag
// form sends the same request. NAM-5 (buyer-first): the binary, env vars, config dir and User-Agent
// carry the product's name, never the generator's, and two kits from one build share no variable.
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { editJson, replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, requestHeader, wireCarries } from "../../core/wire.js";
import { ref } from "./refs.js";
import type { Step } from "../../../src/wirekit/index.js";
import { argvFor, authLoginBlocked, CANARY, cliBindingFor, cliTarget, commandTree, freshHome, GENERATOR_NAMES, hasCli, kebab, pageSteps, productNames, rejectsOption, runCli } from "./support.js";

// v2: the positionals are the binding's, in path order. A path parameter the CLI takes from its
// context (gh's owner and repo, from the checkout, -R or GH_REPO) is not argv; v1 typed every path
// value positionally, which no CLI with a repo context accepts. The id (the last path parameter) must
// be positional. --json is no longer added (the row reads only the wire).
export const nam3 = defineCriterion({
  id: "cli/NAM-3",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/issue/view/view.go", 51, 'Use: "view {<number> | <url>}"'), ref.stripe("pkg/cmd/resource/operation.go", 177, "validators.ExactArgs(len(urlParams))")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const get = ctx.role("get");
    if (!get) return { na: "the API has no get-by-id operation" };
    return Object.keys(get.args.path).length ? true : { na: "the get operation has no path parameter" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const binding = cliBindingFor(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${get.opKey}`);
    const order = [...get.opKey.split("#")[0]!.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
    const positional = order.filter((name) => binding.positionals.includes(name));
    const context = order.filter((name) => !binding.positionals.includes(name));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `path parameters ${order.join(", ")}; positional: ${positional.join(", ") || "none"}; from the CLI's context: ${context.join(", ") || "none"}` }];
    const id = order[order.length - 1];
    if (!positional.length || !id || !positional.includes(id)) return ctx.fail(`the id <${id}> of ${binding.argv.join(" ")} is not a positional argument`, evidence);
    const values = positional.map((name) => [name, String(get.args.path[name])] as const);
    const script = { steps: [{ match: get.match, respond: [get.ok()] }] };
    // In path order: each value must sit later in the request path than the one before it.
    const carries = (path: string) => {
      let at = -1;
      for (const [, value] of values) {
        const next = path.indexOf(encodeURIComponent(value), at + 1);
        if (next < 0) return false;
        at = next;
      }
      return true;
    };
    const positionalRun = await runCli(ctx, [...binding.argv, ...values.map(([, value]) => value)], { script });
    const posPath = positionalRun.wire[0]?.request.path ?? "";
    evidence.push({ kind: "wire", summary: `${positionalRun.line}: exit ${positionalRun.exit}, ${positionalRun.wire.map(describeRequest).join(" | ") || "no request"}` });
    if (!positionalRun.wire.length || !carries(posPath)) return ctx.fail(`${binding.argv.join(" ")} <${values.map(([name]) => name).join("> <")}> does not put the positional values in the path in order (exit ${positionalRun.exit})`, evidence);
    const flagged = await runCli(ctx, [...binding.argv, ...values.flatMap(([name, value]) => [`--${kebab(name)}`, value])], { script });
    evidence.push({ kind: "wire", summary: `${flagged.line}: exit ${flagged.exit}, ${flagged.wire.map(describeRequest).join(" | ") || "no request"}` });
    if (!flagged.wire.length || flagged.wire[0]!.request.path !== posPath) return ctx.partial(`path params work as positionals; the flag form (${values.map(([name]) => `--${kebab(name)}`).join(" ")}) does not send the same request`, evidence);
    return ctx.pass(`${binding.argv.join(" ")} takes ${values.map(([name]) => `<${name}>`).join(" ")} positionally in path order, and the flag form sends the same ${describeRequest(positionalRun.wire[0]!)}`, evidence);
  },
  redFixtures: [
    {
      id: "positionals-ignored",
      describe: "the CLI binds path params only from flags and treats a positional as a stray argument",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "const raw = fromFlag ?? free.shift();", "const raw = fromFlag;", "ignore positional path values"));
      },
    },
  ],
});

/**
 * The CLI's own settings variables: the manifest's credential and base URL names, plus every name in
 * `help environment` for a setting this rubric names (a token or key, a base URL or host, a profile, a
 * config dir, debug). Variables of other tools the CLI honors (EDITOR, PAGER, GIT_EDITOR, a renderer's
 * style) are not its names to choose. `all` is every documented name, for the generator check.
 */
async function envNames(ctx: RunContext): Promise<{ names: string[]; all: string[]; source: string }> {
  const names = new Set<string>();
  const all = new Set<string>();
  const env = ctx.subject.manifest?.env.cli;
  if (env?.credential) names.add(env.credential);
  if (env?.baseUrl) names.add(env.baseUrl);
  const help = await runCli(ctx, ["help", "environment"]);
  const own = /_(TOKEN|ACCESS_TOKEN|API_KEY|KEY|SECRET|BASE_URL|API_URL|URL|HOST|PROFILE|CONFIG_DIR|CONFIG|DEBUG|LOG|ENV|ENVIRONMENT)$/;
  if (help.exit === 0) {
    for (const match of help.stdout.matchAll(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g)) {
      all.add(match[0]);
      if (own.test(match[0]) && !/^(XDG|HTTPS?|NO|ALL|NODE)_/.test(match[0])) names.add(match[0]);
    }
  }
  for (const name of names) all.add(name);
  return { names: [...names], all: [...all], source: help.exit === 0 ? "help environment and the manifest" : "the manifest" };
}

function filesUnder(dir: string, root = dir, out: string[] = []): string[] {
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesUnder(path, root, out);
    else out.push(relative(root, path));
  }
  return out;
}

const normalized = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

// v2: the product goes by its name or its initials (GitHub: gh, GH_TOKEN, ~/.config/gh); v1 took only
// the API name's first word, so gh was "not named after github". Env vars are the CLI's own settings
// variables (credential, base URL, host, profile, config dir, debug), not other tools' it honors
// (EDITOR, PAGER); every documented name is still checked for a generator's name. The read runs
// without --json (the row reads the wire). auth login is not run where it would write the OS keychain;
// the config dir is then read from what the CLI wrote under HOME on its own, or left unmeasured.
export const nam5 = defineCriterion({
  id: "cli/NAM-5",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 45, "GH_TOKEN"), ref.flyctl("internal/config/config.go", 26, "FLY_ACCESS_TOKEN")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const target = cliTarget(ctx);
    if (!target) return ctx.unknown("the subject has no CLI load spec");
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const products = productNames(ctx.subject);
    const productText = products.join(" or ");
    const named = (text: string) => products.some((name) => normalized(text).includes(name));
    const evidence: EvidenceRef[] = [];
    const fails: string[] = [];
    const partials: string[] = [];
    const unmeasured: string[] = [];
    const generatorIn = (text: string) => GENERATOR_NAMES.find((name) => normalized(text).includes(normalized(name)));

    // Binary name.
    if (generatorIn(target.bin)) fails.push(`the binary ${target.bin} carries a generator's name`);
    else if (products.length && !named(target.bin)) partials.push(`the binary ${target.bin} is not named after ${productText}`);
    evidence.push({ kind: "text", summary: `binary ${target.bin}; product names ${productText || "unknown"}` });

    // Env vars: product prefix, no generator prefix.
    const { names, all, source } = await envNames(ctx);
    evidence.push({ kind: "text", summary: `settings env vars from ${source}: ${names.join(", ") || "none"}` });
    for (const name of all) if (generatorIn(name.split("_")[0]!)) fails.push(`${name} is named after a generator`);
    if (fails.length) return ctx.fail(fails.join("; "), evidence);
    const unprefixed = names.filter((name) => products.length && !products.some((product) => normalized(name.split("_")[0]!) === product || normalized(name).startsWith(product)) && !generatorIn(name.split("_")[0]!));
    if (unprefixed.length) partials.push(`${unprefixed.join(", ")} not prefixed with ${products.map((product) => `${product.toUpperCase()}_`).join(" or ")}`);

    // User-Agent and a generator-named credential that must not be used.
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const callHome = freshHome(ctx);
    const call = await runCli(ctx, argvFor(binding, role.args), { script, home: callHome });
    const ua = call.wire[0] ? requestHeader(call.wire[0], "user-agent") : undefined;
    evidence.push({ kind: "wire", summary: `User-Agent: ${ua ?? "none"} (exit ${call.exit})` });
    if (!call.wire.length) return ctx.unknown(`the CLI sent no request for ${role.opKey} (exit ${call.exit}): ${call.stderr.slice(0, 160)}`, evidence);
    if (ua && generatorIn(ua)) fails.push(`the User-Agent ${ua} names a generator`);
    else if (!ua || (products.length && !named(ua))) partials.push(`the User-Agent ${ua ?? "(none)"} does not name ${productText || "the product"}`);
    const foreign = await runCli(ctx, argvFor(binding, role.args), { script, credential: null, env: { LOCKSTEP_TOKEN: "bench-canary-generator", STAINLESS_API_KEY: "bench-canary-generator", SPEAKEASY_API_KEY: "bench-canary-generator" } });
    const leaked = foreign.wire.some((exchange) => wireCarries(exchange, "bench-canary-generator"));
    evidence.push({ kind: "wire", summary: `only generator-named credential vars set: ${foreign.wire.length} requests, canary sent ${leaked}` });
    if (leaked) fails.push("a credential in a generator-named env var is sent to the API");

    // Config dir: where auth login stores the key, or what the CLI wrote under HOME on its own.
    const blocked = authLoginBlocked(ctx);
    const home = freshHome(ctx);
    const login = blocked ? undefined : await runCli(ctx, ["auth", "login", "--with-token"], { home, stdin: `${CANARY}\n`, credential: null });
    const written = login?.exit === 0 ? filesUnder(home) : filesUnder(callHome);
    const where = login?.exit === 0 ? "auth login wrote" : "a call wrote";
    if (written.length) {
      evidence.push({ kind: "file", summary: `${where} ${written.slice(0, 4).join(", ")} under HOME` });
      if (written.some((file) => generatorIn(file))) fails.push(`the config path ${written.find((file) => generatorIn(file))} names a generator`);
      else if (products.length && !written.some((file) => named(file))) partials.push(`the config dir (${written[0]}) is not named after ${productText}`);
    } else {
      evidence.push({ kind: "exit", summary: blocked ? `auth login not run: ${blocked}; a call wrote nothing under HOME` : `auth login --with-token exit ${login?.exit}; config dir not checked` });
      unmeasured.push("the config dir");
    }

    // Two kits from one build share no variable (kit subjects only).
    if (ctx.subject.kind === "kit" && ctx.subject.lockstepCli) {
      const otherSpec = ctx.subject.specId === "widget" ? "harbor" : "widget";
      try {
        const other = await ctx.kit(otherSpec);
        const otherNames = [other.manifest?.env.cli?.credential, other.manifest?.env.cli?.baseUrl].filter((name): name is string => Boolean(name));
        const shared = otherNames.filter((name) => names.includes(name));
        evidence.push({ kind: "text", summary: `the ${otherSpec} kit from the same build reads ${otherNames.join(", ")}; shared: ${shared.join(", ") || "none"}` });
        if (shared.length) fails.push(`this kit and the ${otherSpec} kit both read ${shared.join(", ")}`);
      } catch (error) {
        evidence.push({ kind: "text", summary: `second kit not built: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}` });
      }
    }
    if (fails.length) return ctx.fail(fails.join("; "), evidence);
    if (partials.length) return ctx.partial(partials.join("; "), evidence);
    if (unmeasured.length) return ctx.unknown(`binary, env vars (${names.join(", ")}) and User-Agent carry the product name, but ${unmeasured.join(" and ")} could not be read`, evidence);
    return ctx.pass(`binary, env vars (${names.join(", ")}), config dir and User-Agent carry the product name; no generator-named variable is read`, evidence);
  },
  redFixtures: [
    {
      id: "generator-token-var",
      describe: "the CLI reads its key from LOCKSTEP_TOKEN instead of a product-named variable",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '"apiKey": "HARBOR_API_KEY"', '"apiKey": "LOCKSTEP_TOKEN"', "read LOCKSTEP_TOKEN"));
      },
    },
  ],
});

const STANDARD_VERBS = new Set(["list", "get", "create", "update", "delete"]);

function cliRows(ctx: RunContext | { subject: RunContext["subject"] }) {
  return (ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.cli ? [{ key: row.key, cli: row.cli }] : []));
}

export const nam1 = defineCriterion({
  id: "cli/NAM-1",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "never fuse a verb with a noun, such as create-store"), ref.heroku("src/lib/confirm-command.ts", undefined, "style guide: topics are plural nouns, commands are verbs")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return cliRows(ctx).length ? true : { na: "the manifest binds no CLI command" };
  },
  async run(ctx) {
    const rows = cliRows(ctx);
    const shape: string[] = [];
    const fused: string[] = [];
    const stutter: string[] = [];
    for (const { cli } of rows) {
      const [resource, verb, ...rest] = cli.argv;
      if (!resource || !verb || rest.length) {
        shape.push(cli.argv.join(" "));
        continue;
      }
      if (!/^[a-z]+(-[a-z]+)*$/.test(verb)) shape.push(cli.argv.join(" "));
      else if (!STANDARD_VERBS.has(verb) && [...STANDARD_VERBS].some((std) => verb.startsWith(`${std}-`))) fused.push(cli.argv.join(" "));
      const parts = verb.split("-");
      if (parts.length > 1 && parts.every((part) => part === parts[0])) stutter.push(cli.argv.join(" "));
      else if (resource.replace(/s$/, "") === verb.replace(/s$/, "")) stutter.push(cli.argv.join(" "));
    }
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${rows.length} commands; off the <resource> <verb> shape: ${shape.length}; fused verb-noun: ${fused.length}${fused.length ? ` (${fused.slice(0, 3).join(", ")})` : ""}; stutter: ${stutter.length}` }];
    if (shape.length > rows.length / 2) return ctx.fail(`${shape.length} of ${rows.length} commands do not read <resource> <verb>: ${shape.slice(0, 3).join(", ")}`, evidence);
    const problems = [shape.length ? `${shape.length} commands off the grammar` : "", fused.length ? `${fused.length} fused verb-noun commands (${fused.slice(0, 2).join(", ")})` : "", stutter.length ? `${stutter.length} stuttered commands (${stutter.slice(0, 2).join(", ")})` : ""].filter(Boolean);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`all ${rows.length} commands read <resource> <verb> with standard or kebab-case action verbs`, evidence);
  },
  redFixtures: [
    {
      id: "verb-noun-words",
      describe: "commands become one fused camelCase word per operation",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const fuse = (value: unknown) => {
          const manifest = value as { operations: Array<{ cli?: { argv: string[] } }> };
          for (const row of manifest.operations) if (row.cli) row.cli.argv = [`${row.cli.argv[1]}${row.cli.argv[0]}`.replace(/-(\w)/g, (_, char: string) => char.toUpperCase())];
          return manifest;
        };
        return fx.mutate(base, editJson("surface-manifest.v2.json", fuse, "fuse resource and verb"));
      },
    },
  ],
});

export const nam2 = defineCriterion({
  id: "cli/NAM-2",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/cmd/resource/operation.go", 183, 'flagName := strings.ReplaceAll(prop, "_", "-")')],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return cliRows(ctx).length ? true : { na: "the manifest binds no CLI command" };
  },
  async run(ctx) {
    const rows = cliRows(ctx);
    const words = new Set<string>();
    const flags = new Set<string>();
    for (const { cli } of rows) {
      for (const word of cli.argv) words.add(word);
      for (const flag of Object.values(cli.flags)) flags.add(flag.replace(/^-+/, ""));
      if (cli.bodyFlag) flags.add(cli.bodyFlag.replace(/^-+/, ""));
    }
    const tree = await commandTree(ctx);
    for (const command of tree?.commands ?? []) for (const flag of command.flags ?? []) flags.add(flag.name.replace(/^-+/, ""));
    const bad = [...words].filter((word) => !/^[a-z][a-z0-9-]*$/.test(word) || /-$|_/.test(word));
    const badFlags = [...flags].filter((flag) => !/^[a-z][a-z0-9-]*$/.test(flag) || /_/.test(flag));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${words.size} command words, ${flags.size} flags; not kebab-case: ${[...bad, ...badFlags.map((flag) => `--${flag}`)].slice(0, 6).join(", ") || "none"}` }];
    const total = words.size + flags.size;
    const wrong = bad.length + badFlags.length;
    if (wrong > total * 0.1) return ctx.fail(`${wrong} of ${total} command and flag names are not lowercase kebab-case`, evidence);
    if (wrong) return ctx.partial(`${wrong} names are not lowercase kebab-case: ${[...bad, ...badFlags].slice(0, 3).join(", ")}`, evidence);
    return ctx.pass(`all ${words.size} command words and ${flags.size} flags are lowercase kebab-case`, evidence);
  },
  redFixtures: [
    {
      id: "camel-and-snake",
      describe: "verbs are camelCase and flags snake_case",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const bend = (value: unknown) => {
          const manifest = value as { operations: Array<{ cli?: { argv: string[]; flags: Record<string, string> } }> };
          for (const row of manifest.operations) {
            if (!row.cli) continue;
            row.cli.argv = row.cli.argv.map((word, index) => (index === 1 ? `${word}Item` : `${word}_`));
            row.cli.flags = Object.fromEntries(Object.entries(row.cli.flags).map(([wire]) => [wire, `--${wire}_x`]));
          }
          return manifest;
        };
        return fx.mutate(base, editJson("surface-manifest.v2.json", bend, "camelCase verbs, snake_case flags"));
      },
    },
  ],
});

/** Where a standard flag applies: everywhere (root), on a read, on a list, on a write, on a delete. */
type FlagPlace = "root" | "read" | "list" | "write" | "delete";
const STANDARD_FLAGS: Array<{ flag: string; short?: string; place: FlagPlace }> = [
  { flag: "help", short: "h", place: "root" },
  { flag: "version", place: "root" },
  { flag: "json", place: "read" },
  { flag: "limit", place: "list" },
  { flag: "all", place: "list" },
  { flag: "yes", short: "y", place: "delete" },
  { flag: "dry-run", place: "write" },
  { flag: "no-input", place: "read" },
  { flag: "debug", place: "read" },
  { flag: "quiet", short: "q", place: "read" },
  { flag: "no-color", place: "read" },
  { flag: "base-url", place: "read" },
  { flag: "profile", place: "read" },
];

// v2: a flag counts as missing when the CLI refuses it as unknown, read from its message: v1 took
// only exit 2 for "unknown", so a CLI whose usage errors exit 1 (gh) had every flag. Each flag is
// tried where the rule applies it (--yes on a destructive command, --dry-run on a write, --limit and
// --all on a list, the rest on a read), not all on the read; --json is no longer added to each run.
export const nam4 = defineCriterion({
  id: "cli/NAM-4",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.clig("content/_index.md", 762, "use standard names for flags"), ref.flyctl("internal/flag/flag.go", 350, "Yes() with shorthand y")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ?? ctx.role("get") ? true : { na: "the API has no list or get operation to try flags on" };
  },
  async run(ctx) {
    const list = ctx.role("list");
    const role = (list ?? ctx.role("get"))!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const server = await ctx.server();
    const readScript = { steps: list?.pagesScript ? (pageSteps(list, 1, 2, server.url) ?? []) : [{ match: role.match, respond: [role.ok()] }] };
    const placeOf = (place: FlagPlace): { argv: string[]; script: { steps: Step[] } } | undefined => {
      if (place === "root") return { argv: [], script: { steps: [] } };
      if (place === "read") return { argv: argvFor(binding, role.args), script: readScript };
      if (place === "list") return list?.pagesScript && cliBindingFor(ctx.subject, list.opKey) ? { argv: argvFor(cliBindingFor(ctx.subject, list.opKey)!, list.args), script: readScript } : undefined;
      const names = place === "delete" ? (["delete"] as const) : (["create", "update", "delete"] as const);
      for (const name of names) {
        const write = ctx.role(name);
        const writeBinding = write ? cliBindingFor(ctx.subject, write.opKey) : undefined;
        if (write && writeBinding) return { argv: argvFor(writeBinding, write.args), script: { steps: [{ match: write.match, respond: [write.ok()] }] } };
      }
      return undefined;
    };
    const missing: string[] = [];
    const tried: string[] = [];
    const skipped: string[] = [];
    for (const { flag, short, place } of STANDARD_FLAGS) {
      const at = placeOf(place);
      if (!at) {
        skipped.push(`--${flag}`);
        continue;
      }
      const values = flag === "limit" ? ["2"] : flag === "base-url" ? [server.url] : flag === "profile" ? ["default"] : [];
      for (const form of [`--${flag}`, ...(short ? [`-${short}`] : [])]) {
        tried.push(form);
        const run = await runCli(ctx, [...at.argv, form, ...values], { script: at.script });
        if (rejectsOption(run, form) || (place === "root" && run.exit !== 0)) missing.push(form);
      }
    }
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${tried.length - missing.length} of ${tried.length} standard flags accepted where they apply; missing: ${missing.join(", ") || "none"}${skipped.length ? `; no command to try ${skipped.join(", ")} on` : ""}` }];
    if (missing.length > 4) return ctx.fail(`${missing.length} standard flags are missing: ${missing.join(", ")}`, evidence);
    if (missing.length) return ctx.partial(`missing standard flags: ${missing.join(", ")}`, evidence);
    return ctx.pass(`all ${tried.length} standard flag forms are accepted where they apply`, evidence);
  },
  redFixtures: [
    {
      id: "nonstandard-flag-names",
      describe: "standard flags are spelled their own way (--nocolor, --dryrun, --api-base, --assume-yes)",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("bin/harbor.mjs", '{ flag: "no-color", type: "boolean"', '{ flag: "nocolor", type: "boolean"', "rename --no-color"),
          replaceInFile("bin/harbor.mjs", '{ flag: "dry-run", type: "boolean"', '{ flag: "dryrun", type: "boolean"', "rename --dry-run"),
          replaceInFile("bin/harbor.mjs", '{ flag: "base-url", type: "string"', '{ flag: "api-base", type: "string"', "rename --base-url"),
          replaceInFile("bin/harbor.mjs", '{ flag: "yes", short: "y", type: "boolean"', '{ flag: "assume-yes", type: "boolean"', "rename --yes and drop -y"),
        );
      },
    },
  ],
});

export const criteria = [nam1, nam2, nam3, nam4, nam5];
