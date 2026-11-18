// cli input rows. INP-4 (buyer-first): a request body can be built from per-field flags generated
// from the schema, from a file (--data @file) and from stdin (--data -), and all three send the same
// body; an update tells an omitted field apart from an explicit null. Compared on the recording server.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bodyJson } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { irOperation } from "./help.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, freshHome, hasCli, kebab, runCli, type CliRun } from "./support.js";

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, inner]) => [key, sorted(inner)]));
  return value;
}

function sentBody(run: CliRun): unknown {
  const exchange = run.wire[0];
  if (!exchange) return undefined;
  const parsed = bodyJson(exchange.request);
  return parsed.ok ? parsed.value : undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

export const inp4 = defineCriterion({
  id: "cli/INP-4",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/api/api.go", 296, "-F key=value, @<path> and @- for file and stdin"), ref.stripe("pkg/cmd/resource/operation.go", 180, "one flag per spec param")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const create = ctx.role("create");
    if (!create) return { na: "the API has no create operation" };
    const body = create.args.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return { na: "the create operation has no JSON object body" };
    return Object.values(body as Record<string, unknown>).some((value) => value === null || typeof value !== "object") ? true : { na: "the create body has no scalar field to make a flag from" };
  },
  async run(ctx) {
    const create = ctx.role("create")!;
    const binding = cliBindingFor(ctx.subject, create.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${create.opKey}`);
    const dataFlag = binding.bodyFlag ?? "--data";
    const body = create.args.body as Record<string, unknown>;
    const scalars = Object.entries(body).filter(([, value]) => value === null || typeof value !== "object");
    const nested = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null && typeof value === "object"));
    const script = { steps: [{ match: create.match, respond: [create.ok()] }] };
    const head = [...binding.argv, ...binding.positionals.map((name) => String(create.args.path[name] ?? `${name}_1`))];
    const evidence: EvidenceRef[] = [];

    const flagArgs = scalars.flatMap(([field, value]) => (typeof value === "boolean" ? [value ? `--${kebab(field)}` : `--no-${kebab(field)}`] : [`--${kebab(field)}`, value === null ? "null" : String(value)]));
    const byFlags = await runCli(ctx, [...head, ...flagArgs, ...(Object.keys(nested).length ? [dataFlag, JSON.stringify(nested)] : []), "--json"], { script });
    evidence.push({ kind: "wire", summary: `${byFlags.line}: exit ${byFlags.exit}, body ${JSON.stringify(sentBody(byFlags))?.slice(0, 160)}` });
    if (byFlags.exit === 2 || !byFlags.wire.length) return ctx.fail(`the body cannot be built from field flags (${flagArgs.filter((arg) => arg.startsWith("--")).join(" ")}): exit ${byFlags.exit} ${byFlags.stderr.slice(0, 160)}`, evidence);
    if (!same(sentBody(byFlags), body)) return ctx.fail(`field flags sent ${JSON.stringify(sentBody(byFlags))?.slice(0, 120)}, not the body ${JSON.stringify(body).slice(0, 120)}`, evidence);

    const gaps: string[] = [];
    const home = freshHome(ctx);
    writeFileSync(join(home, "bench-body.json"), JSON.stringify(body));
    const byFile = await runCli(ctx, [...head, dataFlag, "@bench-body.json", "--json"], { script, home });
    evidence.push({ kind: "wire", summary: `${dataFlag} @file: exit ${byFile.exit}, same body ${same(sentBody(byFile), body)}` });
    if (!same(sentBody(byFile), body)) gaps.push(`${dataFlag} @file does not send the same body (exit ${byFile.exit})`);
    const byStdin = await runCli(ctx, [...head, dataFlag, "-", "--json"], { script, stdin: JSON.stringify(body) });
    evidence.push({ kind: "wire", summary: `${dataFlag} - from stdin: exit ${byStdin.exit}, same body ${same(sentBody(byStdin), body)}` });
    if (!same(sentBody(byStdin), body)) gaps.push(`${dataFlag} - (stdin) does not send the same body (exit ${byStdin.exit})`);

    // Omitted versus explicit null on an update with a nullable field.
    const update = ctx.role("update");
    const updateBinding = update ? cliBindingFor(ctx.subject, update.opKey) : undefined;
    const op = update ? irOperation(ctx.subject, update.opKey) : undefined;
    const ir = op?.body;
    const schemaProps = ir?.kind === "object" ? ir.properties : undefined;
    const nullable = schemaProps ? Object.entries(schemaProps).find(([, schema]) => (schema as { nullable?: boolean }).nullable)?.[0] : undefined;
    if (update && updateBinding && nullable && update.args.body && typeof update.args.body === "object") {
      const base = Object.fromEntries(Object.entries(update.args.body as Record<string, unknown>).filter(([key]) => key !== nullable));
      const updHead = [...updateBinding.argv, ...updateBinding.positionals.map((name) => String(update.args.path[name] ?? `${name}_1`))];
      const updScript = { steps: [{ match: update.match, respond: [update.ok()] }] };
      const cleared = await runCli(ctx, [...updHead, updateBinding.bodyFlag ?? dataFlag, JSON.stringify(base), `--${kebab(nullable)}`, "null", "--json"], { script: updScript });
      const omitted = await runCli(ctx, [...updHead, updateBinding.bodyFlag ?? dataFlag, JSON.stringify(base), "--json"], { script: updScript });
      const clearedBody = sentBody(cleared) as Record<string, unknown> | undefined;
      const omittedBody = sentBody(omitted) as Record<string, unknown> | undefined;
      evidence.push({ kind: "wire", summary: `update --${kebab(nullable)} null: ${JSON.stringify(clearedBody)?.slice(0, 100)}; omitted: ${JSON.stringify(omittedBody)?.slice(0, 100)}` });
      if (!(clearedBody && clearedBody[nullable] === null)) gaps.push(`--${kebab(nullable)} null does not send an explicit null`);
      if (!(omittedBody && !(nullable in omittedBody))) gaps.push(`an omitted ${nullable} is still sent`);
    }
    if (gaps.length) return ctx.partial(`field flags build the body, but ${gaps.join("; ")}`, evidence);
    return ctx.pass(`field flags, ${dataFlag} @file and ${dataFlag} - send the same body${nullable ? `; --${kebab(nullable)} null sends null and an omitted field is not sent` : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "field-flags-dropped",
      describe: "body field flags are parsed but never written into the request body",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "setPath(copy, option.bodyPath ?? [option.wire], value);", "void value;", "drop field flag values"));
      },
    },
  ],
});

function readTarget(ctx: RunContext) {
  const list = ctx.role("list");
  const role = (list ?? ctx.role("get"))!;
  const binding = cliBindingFor(ctx.subject, role.opKey);
  const script = { steps: list?.pagesScript ? list.pagesScript(1, 2) : [{ match: role.match, respond: [role.ok()] }] };
  return { role, binding, script };
}

export const inp1 = defineCriterion({
  id: "cli/INP-1",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/src/util/did-you-mean.ts", 9, "Jaro-Winkler suggestions"), ref.clig("content/_index.md", 463, "suggest corrections")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ?? ctx.role("get") ? true : { na: "the API has no list or get operation" };
  },
  async run(ctx) {
    const { binding, role, script } = readTarget(ctx);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const argv = argvFor(binding, role.args);
    const evidence: EvidenceRef[] = [];
    const bogus = await runCli(ctx, [...argv, "--bench-bogus", "1"], { script });
    evidence.push({ kind: "exit", summary: `--bench-bogus 1: exit ${bogus.exit}, ${bogus.wire.length} requests` });
    if (bogus.wire.length || bogus.exit !== 2) return ctx.fail(`an unknown flag ${bogus.wire.length ? "still sends the request" : `exits ${bogus.exit}`}`, evidence);
    const problems: string[] = [];
    const [resource, verb] = binding.argv;
    const typo = await runCli(ctx, [resource!.slice(0, -1) + (resource!.endsWith("x") ? "y" : "x"), verb!], { script });
    evidence.push({ kind: "exit", summary: `resource typo: exit ${typo.exit}, suggests ${resource} ${typo.stderr.includes(resource!)}` });
    if (typo.exit !== 2 || typo.wire.length) problems.push(`a mistyped resource exits ${typo.exit}`);
    else if (!typo.stderr.includes(resource!)) problems.push("a mistyped resource gets no did-you-mean");
    const extra = await runCli(ctx, [...argv, "bench-extra-positional"], { script });
    evidence.push({ kind: "exit", summary: `extra positional: exit ${extra.exit}, ${extra.wire.length} requests` });
    if (extra.exit !== 2 || extra.wire.length) problems.push(`an extra positional exits ${extra.exit} with ${extra.wire.length} requests`);
    if (verb && verb.length > 3) {
      const prefix = await runCli(ctx, [resource!, verb.slice(0, verb.length - 1), ...argv.slice(2)], { script });
      evidence.push({ kind: "exit", summary: `verb prefix ${verb.slice(0, -1)}: exit ${prefix.exit}, ${prefix.wire.length} requests` });
      if (prefix.wire.length) problems.push("a verb prefix runs the command (abbreviation)");
    }
    if (problems.length) return ctx.partial(`unknown flags exit 2 with no request, but ${problems.join("; ")}`, evidence);
    return ctx.pass("unknown flags, mistyped commands, extra positionals and prefixes exit 2 before any request, with did-you-mean", evidence);
  },
  redFixtures: [
    {
      id: "unknown-flags-accepted",
      describe: "an unknown flag is ignored and the request runs",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'parsed.problems.push("unknown flag --" + name + (near ? ". Did you mean --" + near + "?" : ""));', "void near;", "ignore unknown flags"));
      },
    },
  ],
});

export const inp2 = defineCriterion({
  id: "cli/INP-2",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "define options in shared metadata; never scan argv by hand")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const list = ctx.role("list");
    const binding = list ? cliBindingFor(ctx.subject, list.opKey) : undefined;
    return binding && Object.keys(binding.flags).length ? true : { na: "the list command has no query flag to parse" };
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey)!;
    const [wire, flag] = Object.entries(binding.flags).find(([name]) => name === list.pagination?.limitParam) ?? Object.entries(binding.flags)[0]!;
    const op = irOperation(ctx.subject, list.opKey);
    const param = op?.queryParams.find((candidate) => candidate.name === wire);
    const value = param?.schema.kind === "integer" ? "2" : param?.schema.kind === "string" && param.schema.enum?.length ? param.schema.enum[0]! : "bench-value";
    const script = { steps: list.pagesScript ? list.pagesScript(1, 2) : [{ match: list.match, respond: [list.ok()] }] };
    const base = argvFor(binding, { ...list.args, query: {} });
    const evidence: EvidenceRef[] = [];
    const inline = await runCli(ctx, [...base, `${flag}=${value}`, "--json"], { script });
    const inlineSent = inline.wire[0] ? new URLSearchParams(inline.wire[0].request.query).get(wire) : null;
    evidence.push({ kind: "wire", summary: `${flag}=${value}: exit ${inline.exit}, ${wire}=${inlineSent}` });
    if (inlineSent !== value) return ctx.fail(`${flag}=${value} does not reach the query (got ${inlineSent}, exit ${inline.exit})`, evidence);
    const problems: string[] = [];
    const spaced = await runCli(ctx, [...base, flag, value, "--json"], { script });
    if ((spaced.wire[0] ? new URLSearchParams(spaced.wire[0].request.query).get(wire) : null) !== value) problems.push(`${flag} ${value} does not reach the query`);
    const get = ctx.role("get");
    const getBinding = get ? cliBindingFor(ctx.subject, get.opKey) : undefined;
    if (get && getBinding?.positionals.length === 1) {
      const dashed = await runCli(ctx, [...getBinding.argv, "--json", "--", "--bench-odd-id"], { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
      const path = dashed.wire[0]?.request.path ?? "";
      evidence.push({ kind: "wire", summary: `-- --bench-odd-id: exit ${dashed.exit}, path ${path || "no request"}` });
      if (!path.includes("--bench-odd-id")) problems.push("-- does not end option parsing");
    }
    const boolFirst = await runCli(ctx, [...base, "--json", flag, value], { script });
    if ((boolFirst.wire[0] ? new URLSearchParams(boolFirst.wire[0].request.query).get(wire) : null) !== value) problems.push("a boolean flag swallows the value after it");
    const negated = await runCli(ctx, [...base, "--no-color", "--json"], { script });
    if (negated.exit === 2) problems.push("--no-<flag> is not accepted");
    if (problems.length) return ctx.partial(`--flag=value works, but ${problems.join("; ")}`, evidence);
    return ctx.pass("--flag=value and --flag value both parse, booleans take no value, --no-flag works and -- ends options", evidence);
  },
  redFixtures: [
    {
      id: "no-inline-values",
      describe: "the parser does not split --flag=value",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'const eq = body.indexOf("=");', "const eq = -1;", "never split on ="));
      },
    },
  ],
});

export const inp3 = defineCriterion({
  id: "cli/INP-3",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/cmd/resource/operation.go", 186, "typed flags with required, format and enum annotations")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const list = ctx.role("list");
    const op = list ? irOperation(ctx.subject, list.opKey) : undefined;
    return op?.queryParams.some((param) => param.schema.kind === "integer" || (param.schema.kind === "string" && param.schema.enum?.length)) ? true : { na: "the list command has no typed (integer or enum) query flag" };
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const op = irOperation(ctx.subject, list.opKey)!;
    const script = { steps: list.pagesScript ? list.pagesScript(1, 2) : [{ match: list.match, respond: [list.ok()] }] };
    const base = argvFor(binding, { ...list.args, query: {} });
    const evidence: EvidenceRef[] = [];
    const bad: string[][] = [];
    for (const param of op.queryParams) {
      const flag = binding.flags[param.name];
      if (!flag) continue;
      if (param.schema.kind === "integer") bad.push([flag, "abc"]);
      else if (param.schema.kind === "string" && param.schema.enum?.length) bad.push([flag, "bench-bogus"]);
    }
    const accepted: string[] = [];
    for (const [flag, value] of bad) {
      const run = await runCli(ctx, [...base, flag!, value!, "--json"], { script });
      evidence.push({ kind: "exit", summary: `${flag} ${value}: exit ${run.exit}, ${run.wire.length} requests` });
      if (run.exit !== 2 || run.wire.length) accepted.push(`${flag} ${value}`);
    }
    if (accepted.length === bad.length) return ctx.fail(`invalid typed input is sent: ${accepted.join(", ")}`, evidence);
    const problems: string[] = [];
    if (accepted.length) problems.push(`still sent: ${accepted.join(", ")}`);
    if (bad.length >= 2) {
      const both = await runCli(ctx, [...base, ...bad[0]!, ...bad[1]!, "--json"], { script });
      const mentions = bad.slice(0, 2).every(([flag]) => both.stderr.includes(flag!));
      evidence.push({ kind: "exit", summary: `two bad values at once: exit ${both.exit}, both named ${mentions}` });
      if (!mentions) problems.push("two problems are not reported at once");
    }
    const get = ctx.role("get");
    const getBinding = get ? cliBindingFor(ctx.subject, get.opKey) : undefined;
    if (get && getBinding?.positionals.length) {
      const bare = await runCli(ctx, [...getBinding.argv, "--json"], { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
      evidence.push({ kind: "exit", summary: `get with no id: exit ${bare.exit}, ${bare.wire.length} requests` });
      if (bare.exit !== 2 || bare.wire.length) problems.push(`a missing id exits ${bare.exit} with ${bare.wire.length} requests`);
    }
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`${bad.length} invalid typed values and a missing id each exit 2 before any request, all problems at once`, evidence);
  },
  redFixtures: [
    {
      id: "integers-unchecked",
      describe: "integer flags are sent as typed, never checked",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("bin/harbor.mjs", '            if (!/^-?\\d+$/.test(text)) {\n                problems.push(label + " must be an integer, got " + JSON.stringify(raw));\n                return undefined;\n            }\n', "", "skip the integer check"),
          replaceInFiles(["bin/harbor.mjs"], /problems\.push\(label \+ " must be one of /g, "void (label + \" must be one of ", "skip the enum check"),
        );
      },
    },
  ],
});

export const inp5 = defineCriterion({
  id: "cli/INP-5",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.clig("content/_index.md", 854, "do not read secrets directly from flags"), ref.gh("pkg/cmd/auth/login/login.go", 87, "auth login --with-token < mytoken.txt")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.subject.manifest?.env.cli?.credential ? true : { na: "the CLI reads no credential" };
  },
  async run(ctx) {
    const role = ctx.role("get") ?? ctx.role("list");
    const binding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
    const evidence: EvidenceRef[] = [];
    const paths: string[] = [];
    if (role && binding) {
      const viaEnv = await runCli(ctx, [...argvFor(binding, role.args), "--json"], { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, credential: "bench-key-inp5-env" });
      if (viaEnv.wire.some((exchange) => exchange.request.headers.some(([, value]) => value.includes("bench-key-inp5-env")) || exchange.request.query.includes("bench-key-inp5-env"))) paths.push("env var");
    }
    const home = freshHome(ctx);
    const login = await runCli(ctx, ["auth", "login", "--with-token"], { home, stdin: "bench-key-inp5-stdin\n", credential: null });
    if (login.exit === 0) paths.push("auth login on stdin");
    evidence.push({ kind: "text", summary: `non-argv key paths: ${paths.join(", ") || "none"}` });
    if (paths.length === 0) return ctx.fail("there is no way to give the key except on the command line", evidence);
    const argvForms: string[] = [];
    if (role && binding) {
      for (const flag of ["--token", "--api-key", "--key"]) {
        const run = await runCli(ctx, [...argvFor(binding, role.args), flag, "bench-key-inp5-argv", "--json"], { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, credential: null });
        if (run.exit !== 2) argvForms.push(flag);
      }
    }
    const asArg = await runCli(ctx, ["auth", "login", "bench-key-inp5-argv"], { home: freshHome(ctx), credential: null });
    if (asArg.exit === 0) argvForms.push("auth login <key>");
    const help = await runCli(ctx, ["--help"]);
    const warned = /shell history|\bps\b|visible to other/i.test(help.stdout);
    evidence.push({ kind: "text", summary: `argv forms accepted: ${argvForms.join(", ") || "none"}; help warns about ps or history: ${warned}` });
    if (argvForms.length && !warned) return ctx.partial(`the key can also go on argv (${argvForms.join(", ")}) with no warning that it leaks to ps and history`, evidence);
    return ctx.pass(`the key comes from ${paths.join(" and ")}, never only argv${argvForms.length ? "; argv forms carry a warning" : "; argv forms are refused"}`, evidence);
  },
  redFixtures: [
    {
      id: "argv-only",
      describe: "the env var is never read and auth login cannot read stdin",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("bin/harbor.mjs", '"apiKey": "HARBOR_API_KEY"', '"apiKey": "BENCH_UNREAD_KEY"', "read an env var nobody sets"),
          replaceInFile("bin/harbor.mjs", 'if (flagOn(parsed, "with-token") || !process.stdin.isTTY) {', "if (false) {", "never read the key from stdin"),
        );
      },
    },
  ],
});

export const criteria = [inp1, inp2, inp3, inp4, inp5];
