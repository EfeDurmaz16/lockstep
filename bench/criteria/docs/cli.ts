// docs CLI rows, measured by running the subject's CLI against the recording server: AG6 (every
// failure without a TTY is one JSON object with a stable reason, a message, a hint, retryable and
// next[] commands, nothing prompts, and a delete needs --yes), CLI1 (--version and per-command help
// with examples), CLI2 (typo suggestions, unknown flags exit 2, distinct documented exit codes), CLI3
// (a table on a TTY, JSON when piped, field selection, NO_COLOR), CLI4 (typed per-field body flags
// with a raw JSON escape hatch, enum values checked before the network).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import { resolvePointer } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { argvFor, cliBindingFor, hasAnsi, jsonDocuments, kebab, runCli, stripAnsi, ttyRunner, type CliRun } from "../cli/support.js";
import { docRoot, markdownFiles, scriptOf } from "./probe.js";
import { ref } from "./refs.js";

const hasCliSurface = (ctx: { subject: { manifest?: { packages: { cli?: unknown } }; hosts?: Record<string, unknown> } }): boolean => Boolean(ctx.subject.manifest?.packages.cli || ctx.subject.hosts?.cli);

function cliRole(ctx: RunContext, names: Array<"get" | "list" | "create" | "delete">): { role: RoleBinding; argv: string[] } | undefined {
  for (const name of names) {
    const role = ctx.role(name);
    const binding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
    if (role && binding) return { role, argv: argvFor(binding, role.args) };
  }
  return undefined;
}

/** The one JSON object a failure printed (stderr first, then stdout), or why there is none. */
function failureObject(run: CliRun): { object?: Record<string, unknown>; why?: string } {
  for (const stream of [run.stderr, run.stdout]) {
    const docs = jsonDocuments(stream).filter((doc): doc is Record<string, unknown> => Boolean(doc) && typeof doc === "object" && !Array.isArray(doc));
    if (docs.length === 1) return { object: docs[0]! };
    if (docs.length > 1) return { why: `${docs.length} JSON objects` };
  }
  return { why: "no JSON object" };
}

const KEYS: Record<string, string[]> = {
  reason: ["reason", "code", "error_code", "errorCode"],
  message: ["message", "error", "detail"],
  hint: ["hint", "suggestion", "help"],
  retryable: ["retryable"],
  next: ["next", "nextSteps", "next_steps"],
};

function contractKeys(object: Record<string, unknown>): string[] {
  const missing: string[] = [];
  for (const [key, names] of Object.entries(KEYS)) {
    const value = names.map((name) => object[name]).find((candidate) => candidate !== undefined);
    const ok = key === "retryable" ? typeof value === "boolean" : key === "next" ? Array.isArray(value) && value.every((item) => typeof item === "string") : typeof value === "string" && value.length > 0;
    if (!ok) missing.push(key);
  }
  return missing;
}

export const ag6 = defineCriterion({
  id: "docs/AG6",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 310, "documented exit codes"), ref.clig("content/_index.md", 463, "machine-readable errors")],
  applies(ctx) {
    if (!hasCliSurface(ctx)) return { na: "the subject ships no CLI" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to fail" };
  },
  async run(ctx) {
    const target = cliRole(ctx, ["get", "list"]);
    if (!target) return ctx.unknown("no CLI binding for the get or list role");
    const { role, argv } = target;
    const evidence: EvidenceRef[] = [];
    const cases: Array<{ name: string; run: CliRun }> = [];
    cases.push({ name: "unknown flag", run: await runCli(ctx, [...argv, "--bench-no-such-flag", "1"], { script: scriptOf(role, [role.ok()]), timeoutMs: 20_000 }) });
    cases.push({ name: "API 404", run: await runCli(ctx, argv, { script: scriptOf(role, [role.error(404, { requestId: "req_ag6" })]), timeoutMs: 20_000 }) });
    cases.push({ name: "no credential", run: await runCli(ctx, argv, { script: scriptOf(role, [role.error(401, { requestId: "req_ag6_auth" })]), credential: null, timeoutMs: 20_000 }) });
    const hard: string[] = [];
    const soft: string[] = [];
    for (const { name, run } of cases) {
      const { object, why } = failureObject(run);
      const missing = object ? contractKeys(object) : [];
      evidence.push({ kind: "exit", summary: `${name}: exit ${run.exit}${run.timedOut ? " (timed out: waiting for input?)" : ""}; ${object ? `JSON keys ${Object.keys(object).join(", ")}${missing.length ? `; missing ${missing.join(", ")}` : ""}` : why}` });
      if (run.timedOut) hard.push(`${name}: the CLI waited for input with no TTY`);
      else if (run.exit === 0) hard.push(`${name}: exit 0`);
      else if (!object) hard.push(`${name}: the failure is not one JSON object (${why})`);
      else if (missing.length) soft.push(`${name}: no ${missing.join(", ")}`);
    }
    const del = cliRole(ctx, ["delete"]);
    if (del) {
      const run = await runCli(ctx, del.argv, { script: scriptOf(del.role, [del.role.ok()]), timeoutMs: 20_000 });
      const sent = run.wire.some((exchange) => exchange.request.method === "DELETE");
      evidence.push({ kind: "exit", summary: `delete without --yes and no TTY: exit ${run.exit}, ${sent ? "the DELETE was sent" : "nothing sent"}${run.timedOut ? ", timed out" : ""}` });
      if (sent) hard.push("a delete runs without --yes");
      else if (run.timedOut) hard.push("a delete without --yes waits for input with no TTY");
    }
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(`every failure is one JSON object, but ${soft.join("; ")}`, evidence);
    return ctx.pass("every failure without a TTY is one JSON object with reason, message, hint, retryable and next[], nothing prompts, and a delete needs --yes", evidence);
  },
  redFixtures: [
    {
      id: "plain-text-errors",
      describe: "the CLI prints failures as plain text",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'err(JSON.stringify({ error: failure.message, reason: failure.reason, exit_code: failure.exit, ...failure.detail }) + "\\n");', 'err("error: " + failure.message + "\\n");', "machine failures print as plain text"));
      },
    },
  ],
});

/** The version a CLI should print: the package version at the docs root. */
function packageVersion(root: string): string | undefined {
  const path = join(docRoot(root), "package.json");
  return existsSync(path) ? ((JSON.parse(readFileSync(path, "utf8")) as { version?: string }).version ?? undefined) : undefined;
}

export const cli1 = defineCriterion({
  id: "docs/CLI1",
  area: "docs",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.clig("content/_index.md", 343, "full help on -h and --help"), ref.clig("content/_index.md", 371, "lead with examples")],
  applies(ctx) {
    return hasCliSurface(ctx) ? true : { na: "the subject ships no CLI" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const version = await runCli(ctx, ["--version"], { timeoutMs: 15_000 });
    const want = packageVersion(ctx.subject.root);
    const printed = version.stdout.trim();
    const versionOk = version.exit === 0 && (want ? printed.includes(want) : /\d+\.\d+\.\d+/.test(printed));
    evidence.push({ kind: "exit", summary: `--version: exit ${version.exit}, printed "${printed.slice(0, 60)}"${want ? ` (package ${want})` : ""}` });
    const commands = [...new Map((ctx.subject.manifest?.operations ?? []).filter((row) => row.cli?.kind === "cli").map((row) => [row.cli!.argv.join(" "), row.cli!.argv] as const)).values()].slice(0, 12);
    let helped = 0;
    let withExamples = 0;
    const noExample: string[] = [];
    for (const argv of commands) {
      const run = await runCli(ctx, [...argv, "--help"], { timeoutMs: 15_000 });
      if (run.exit !== 0) continue;
      helped += 1;
      const text = stripAnsi(`${run.stdout}\n${run.stderr}`);
      if (/^\s*examples?\b/im.test(text) || /^\s*\$\s+\S+/m.test(text)) withExamples += 1;
      else noExample.push(argv.join(" "));
    }
    const short = commands[0] ? await runCli(ctx, [...commands[0], "-h"], { timeoutMs: 15_000 }) : undefined;
    evidence.push({ kind: "exit", summary: `--help on ${commands.length} commands: ${helped} exit 0, ${withExamples} show examples; -h ${short ? `exit ${short.exit}` : "not tried"}` });
    if (!versionOk) return ctx.fail(`--version ${version.exit === 0 ? `prints "${printed.slice(0, 40)}", not the package version` : `exits ${version.exit}`}`, evidence);
    if (!commands.length) return ctx.unknown("the manifest binds no CLI command to ask for help", evidence);
    if (helped < commands.length) return ctx.fail(`${commands.length - helped} of ${commands.length} commands fail on --help`, evidence);
    const gaps = [...(withExamples < helped ? [`${helped - withExamples} commands' help shows no example (${noExample.slice(0, 3).join(", ")})`] : []), ...(short && short.exit !== 0 ? ["-h does not show help"] : [])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`--version prints the package version, and every command's --help (and -h) shows examples`, evidence);
  },
  redFixtures: [
    {
      id: "version-flag-missing",
      describe: "the CLI treats --version as an unknown flag",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'if (flagOn(parsed, "version") && !command) {', 'if (flagOn(parsed, "version") && !command) { out("version unknown\\n"); return 2;', "--version prints no version and exits 2"));
      },
    },
  ],
});

/** A one-letter typo of a word (drop the second letter). */
function typo(word: string): string {
  return word.length > 3 ? `${word[0]}${word.slice(2)}` : `${word}x`;
}

export const cli2 = defineCriterion({
  id: "docs/CLI2",
  area: "docs",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("internal/ghcmd/cmd_test.go", 74, "unknown flag"), ref.gh("pkg/cmd/root/help_topic.go", 310, "exit codes 0, 1, 2 cancel, 4 auth")],
  applies(ctx) {
    if (!hasCliSurface(ctx)) return { na: "the subject ships no CLI" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation" };
  },
  async run(ctx) {
    const target = cliRole(ctx, ["list", "get"]);
    if (!target) return ctx.unknown("no CLI binding for the list or get role");
    const { role, argv } = target;
    const evidence: EvidenceRef[] = [];
    const word = argv[0]!;
    const misspelled = await runCli(ctx, [typo(word), ...argv.slice(1)], { script: scriptOf(role, [role.ok()]), timeoutMs: 15_000 });
    const suggested = misspelled.exit !== 0 && `${misspelled.stdout}\n${misspelled.stderr}`.includes(word);
    const flag = await runCli(ctx, [...argv, "--bench-no-such-flag", "2"], { script: scriptOf(role, [role.ok()]), timeoutMs: 15_000 });
    const ok = await runCli(ctx, argv, { script: scriptOf(role, [role.ok()]), timeoutMs: 15_000 });
    const api = await runCli(ctx, argv, { script: scriptOf(role, [role.error(404, { requestId: "req_cli2" })]), timeoutMs: 15_000 });
    const auth = await runCli(ctx, argv, { script: scriptOf(role, [role.error(401, { requestId: "req_cli2_auth" })]), credential: null, timeoutMs: 15_000 });
    const slow = await runCli(ctx, argv, { script: { steps: [{ match: role.match, delayMs: 8_000, respond: [role.ok()] }] }, signal: { name: "SIGINT", afterMs: 1_500 }, timeoutMs: 20_000 });
    const cancelExit = slow.exit ?? (slow.signal ? 128 + 2 : null);
    const codes = { ok: ok.exit, api: api.exit, usage: flag.exit, auth: auth.exit, cancel: cancelExit };
    const distinct = new Set([codes.ok, codes.api, codes.usage, codes.auth, codes.cancel]).size === 5;
    const docs = markdownFiles(ctx.subject.root).map((file) => readFileSync(join(docRoot(ctx.subject.root), file), "utf8")).join("\n");
    const helpTopics = await runCli(ctx, ["help", "exit-codes"], { timeoutMs: 10_000 });
    const documented = /exit codes?/i.test(docs) || (helpTopics.exit === 0 && /\b0\b[\s\S]*\b2\b/.test(helpTopics.stdout));
    evidence.push({ kind: "exit", summary: `typo "${typo(word)}": exit ${misspelled.exit}, suggests "${word}" ${suggested}; unknown flag: exit ${flag.exit}; exit codes ok ${codes.ok}, API error ${codes.api}, usage ${codes.usage}, auth ${codes.auth}, cancel ${codes.cancel}; documented ${documented}` });
    if (flag.exit === 0) return ctx.fail("an unknown flag is accepted (exit 0)", evidence);
    if (misspelled.exit === 0) return ctx.fail("a misspelled command runs (exit 0)", evidence);
    const gaps = [...(suggested ? [] : ["a typo gets no suggestion"]), ...(flag.exit === 2 ? [] : [`an unknown flag exits ${flag.exit}, not 2`]), ...(distinct ? [] : ["success, API error, usage, auth and cancel do not each have their own exit code"]), ...(documented ? [] : ["the exit codes are not documented"])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("typos get a suggestion, an unknown flag exits 2, and success, API error, usage, auth and cancel each have their own documented exit code", evidence);
  },
  redFixtures: [
    {
      id: "unknown-flags-accepted",
      describe: "the CLI ignores unknown flags and suggests nothing",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'parsed.problems.push("unknown flag', 'void ("unknown flag', "unknown flags are dropped silently"));
      },
    },
  ],
});

export const cli3 = defineCriterion({
  id: "docs/CLI3",
  area: "docs",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 150, "--json, --jq, pretty only on a terminal"), ref.clig("content/_index.md", 642, "NO_COLOR")],
  applies(ctx) {
    if (!hasCliSurface(ctx)) return { na: "the subject ships no CLI" };
    return ctx.role("list") ?? ctx.role("get") ? true : { na: "the API has no list or get operation" };
  },
  async run(ctx) {
    const target = cliRole(ctx, ["list", "get"]);
    if (!target) return ctx.unknown("no CLI binding for the list or get role");
    const { role, argv } = target;
    const evidence: EvidenceRef[] = [];
    const ok = scriptOf(role, [role.ok()]);
    const piped = await runCli(ctx, argv, { script: ok, timeoutMs: 15_000 });
    const pipedJson = jsonDocuments(piped.stdout).length > 0;
    const sample = role.item?.() ?? (role.ok().body && "json" in role.ok().body! ? (role.ok().body as { json: unknown }).json : undefined);
    const field = sample && typeof sample === "object" && !Array.isArray(sample) ? Object.keys(sample as Record<string, unknown>).find((key) => key !== "object") : undefined;
    let selected: string | undefined;
    if (field) {
      for (const extra of [["--fields", field], ["--json", field], ["--jq", `.`]]) {
        const run = await runCli(ctx, [...argv, ...extra], { script: ok, timeoutMs: 15_000 });
        if (run.exit === 0 && jsonDocuments(run.stdout).length) {
          selected = extra.join(" ");
          break;
        }
      }
    }
    let table: boolean | undefined;
    let noColor: boolean | undefined;
    if (ttyRunner()) {
      const tty = await runCli(ctx, argv, { script: ok, tty: true, timeoutMs: 20_000 });
      const text = stripAnsi(tty.stdout).trim();
      table = tty.exit === 0 && text.length > 0 && !/^[[{]/.test(text);
      const plain = await runCli(ctx, argv, { script: ok, tty: true, env: { NO_COLOR: "1" }, timeoutMs: 20_000 });
      noColor = plain.exit === 0 && !hasAnsi(plain.stdout);
    }
    evidence.push({ kind: "exit", summary: `piped: ${pipedJson ? "JSON" : `not JSON ("${piped.stdout.trim().slice(0, 40)}")`}; field selection ${selected ?? "none worked"}; TTY: ${table === undefined ? "no pty runner" : table ? "human output" : "JSON or nothing"}; NO_COLOR ${noColor === undefined ? "not tried" : noColor ? "honored" : "ignored"}` });
    if (!pipedJson) return ctx.fail("piped output is not JSON", evidence);
    const gaps = [...(selected ? [] : ["no field selection (--fields, --json <fields> or --jq)"]), ...(table === false ? ["a TTY gets JSON, not a human table"] : []), ...(noColor === false ? ["NO_COLOR is ignored"] : [])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    if (table === undefined) return ctx.unknown("piped JSON and field selection work; no pseudo-terminal runner, so the TTY table and NO_COLOR are not measured", evidence);
    return ctx.pass("a TTY gets human output, piped output is JSON, fields can be selected, and NO_COLOR is honored", evidence);
  },
  redFixtures: [
    {
      id: "piped-output-not-json",
      describe: "the CLI prints values with String() instead of JSON",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'if (state.mode === "json") {\n        out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\\n");', 'if (state.mode === "json") {\n        out(String(shaped) + "\\n");', "--json and piped output print String(value)"));
      },
    },
  ],
});

export const cli4 = defineCriterion({
  id: "docs/CLI4",
  area: "docs",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 1, "gh issue create --title --body per-field flags")],
  applies(ctx) {
    if (!hasCliSurface(ctx)) return { na: "the subject ships no CLI" };
    const create = ctx.role("create");
    return create && create.args.body && typeof create.args.body === "object" && !Array.isArray(create.args.body) ? true : { na: "the API has no create operation with an object body" };
  },
  async run(ctx) {
    const create = ctx.role("create")!;
    const binding = cliBindingFor(ctx.subject, create.opKey);
    if (!binding) return ctx.unknown(`no CLI binding for ${create.opKey}`);
    const body = create.args.body as Record<string, unknown>;
    const scalars = Object.entries(body).filter(([, value]) => ["string", "number", "boolean"].includes(typeof value));
    const base = argvFor(binding, { ...create.args, body: undefined }, { bodyAs: "none" });
    const evidence: EvidenceRef[] = [];
    const sentBody = (run: CliRun): Record<string, unknown> | undefined => {
      const exchange = run.wire.find((candidate) => candidate.request.method === create.match.method);
      if (!exchange) return undefined;
      try {
        return JSON.parse(Buffer.from(exchange.request.bodyBase64, "base64").toString("utf8")) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    };
    const pairs = scalars.map(([name, value]) => [`--${kebab(name)}`, String(value)] as const);
    const flags = pairs.flat();
    const rest = Object.fromEntries(Object.entries(body).filter(([, value]) => !["string", "number", "boolean"].includes(typeof value)));
    const raw = binding.bodyFlag ?? "--data";
    const perField = await runCli(ctx, [...base, ...flags, ...(Object.keys(rest).length ? [raw, JSON.stringify(rest)] : [])], { script: scriptOf(create, [create.ok()]), timeoutMs: 15_000 });
    const perFieldBody = sentBody(perField);
    const fieldsOk = Boolean(perFieldBody) && scalars.every(([name, value]) => perFieldBody![name] === value);
    const escape = await runCli(ctx, [...base, raw, JSON.stringify(body)], { script: scriptOf(create, [create.ok()]), timeoutMs: 15_000 });
    const escapeOk = JSON.stringify(sentBody(escape) ?? null) === JSON.stringify(body);
    // An enum field of the body (from the spec), set to a value outside it.
    const model = ctx.spec();
    const op = model?.operations.find((candidate) => candidate.key === create.opKey.split("#")[0]);
    let schema = op?.body?.schema as Record<string, unknown> | undefined;
    if (schema && typeof schema.$ref === "string" && model) {
      schema = resolvePointer(model.root, schema.$ref) as Record<string, unknown> | undefined;
    }
    const enumField = Object.entries((schema?.properties as Record<string, Record<string, unknown>> | undefined) ?? {}).find(([, prop]) => Array.isArray(prop.enum))?.[0];
    let enumChecked: boolean | undefined;
    if (enumField) {
      const bad = await runCli(ctx, [...base, ...pairs.filter(([flag]) => flag !== `--${kebab(enumField)}`).flat(), `--${kebab(enumField)}`, "bench_not_a_value"], { script: scriptOf(create, [create.ok()]), timeoutMs: 15_000 });
      enumChecked = bad.exit === 2 && bad.wire.length === 0;
      evidence.push({ kind: "exit", summary: `--${kebab(enumField)} bench_not_a_value: exit ${bad.exit}, ${bad.wire.length} requests` });
    }
    evidence.unshift({ kind: "wire", summary: `per-field flags (${pairs.map(([flag]) => flag).join(" ") || "none"}): exit ${perField.exit}, body ${fieldsOk ? "matches" : `differs (${JSON.stringify(perFieldBody ?? null).slice(0, 80)})`}; ${raw} JSON: exit ${escape.exit}, body ${escapeOk ? "matches" : "differs"}` });
    if (!fieldsOk && !escapeOk) return ctx.fail("neither per-field flags nor a raw JSON body reach the request", evidence);
    if (!fieldsOk) return ctx.fail(`request bodies take only raw JSON (${raw}); per-field flags do not reach the body`, evidence);
    const gaps = [...(escapeOk ? [] : [`no raw JSON escape hatch through ${raw}`]), ...(enumChecked === false ? [`a value outside the enum of ${enumField} is not rejected with exit 2 before the network`] : [])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`per-field flags build the body, ${raw} takes raw JSON${enumField ? `, and a bad ${enumField} exits 2 before the network` : " (the body declares no enum to check)"}`, evidence);
  },
  redFixtures: [
    {
      id: "json-only-bodies",
      describe: "the CLI drops every per-field body flag",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "bodyFields.push([option, value]);", "void [option, value];", "per-field body flags never reach the body"));
      },
    },
  ],
});

export const cliCriteria = [ag6, cli1, cli2, cli3, cli4];
