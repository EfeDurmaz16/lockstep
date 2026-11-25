// cli input rows. INP-4 (buyer-first): a request body can be built from per-field flags generated
// from the schema, from a file (--data @file) and from stdin (--data -), and all three send the same
// body; an update tells an omitted field apart from an explicit null. Compared on the recording server.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bodyJson } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { argvFor, authLoginBlocked, bodyFields, bodyShape, boundSpecOps, cliBindingFor, freshHome, hasCli, isScalarUnion, jsonArgs, kebab, opFacts, pageSteps, rejectsOption, runCli, type CliRun } from "./support.js";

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

/** How many text-or-number body fields INP-4 tries with a plain word before it stops looking. */
const UNION_FIELDS_TRIED = 40;

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// v2: a body field goes where the CLI's binding puts it (a positional such as gh label create <name>,
// or its own flag such as --color), else --<field>; v1 always typed --<field>, which no CLI with a
// positional name accepts. Nullable fields come from the spec (bench's reading), not the kit's model;
// with no spec the omitted-versus-null part is not measured. No --json on the runs (the row reads the
// wire).
// v3: one more part of "per-field flags generated from the schema". When the API types a body field
// as text or a number (a oneOf or anyOf of scalars, as GitHub's issue title), the field's flag must
// take a plain word. v2 sent only the create role's fields, so a CLI that demands JSON for such a
// field on another command (the regrade's finding on the GitHub kit, grade-cli.md:83) passed. The
// write commands in the manifest that have such a field (the text alternative with no enum, pattern
// or format; at most 40 of them) are run with a plain word; it is a gap only when the CLI sends
// nothing and its refusal is about that flag.
export const inp4 = defineCriterion({
  id: "cli/INP-4",
  area: "cli",
  version: 3,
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
    const fields = bodyFields(binding);
    const body = create.args.body as Record<string, unknown>;
    const scalars = Object.entries(body).filter(([, value]) => value === null || typeof value !== "object");
    const nested = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null && typeof value === "object"));
    const script = { steps: [{ match: create.match, respond: [create.ok()] }] };
    const head = [...binding.argv, ...binding.positionals.map((name) => String(create.args.path[name] ?? `${name}_1`))];
    const evidence: EvidenceRef[] = [];
    const unmeasured: string[] = [];

    const positionalValues = fields.positionals.filter((name) => body[name] !== undefined).map((name) => (typeof body[name] === "string" ? (body[name] as string) : JSON.stringify(body[name])));
    const flagArgs = scalars
      .filter(([field]) => !fields.positionals.includes(field))
      .flatMap(([field, value]) => {
        const flag = fields.flags[field] ?? `--${kebab(field)}`;
        if (typeof value === "boolean" && !fields.flags[field]) return [value ? flag : `--no-${kebab(field)}`];
        return [flag, value === null ? "null" : String(value)];
      });
    const byFlags = await runCli(ctx, [...head, ...positionalValues, ...flagArgs, ...(Object.keys(nested).length ? [dataFlag, JSON.stringify(nested)] : [])], { script });
    evidence.push({ kind: "wire", summary: `${byFlags.line}: exit ${byFlags.exit}, body ${JSON.stringify(sentBody(byFlags))?.slice(0, 160)}` });
    if (!byFlags.wire.length) return ctx.fail(`the body cannot be built from field flags (${flagArgs.filter((arg) => arg.startsWith("--")).join(" ")}): exit ${byFlags.exit} ${byFlags.stderr.slice(0, 160)}`, evidence);
    if (!same(sentBody(byFlags), body)) return ctx.fail(`field flags sent ${JSON.stringify(sentBody(byFlags))?.slice(0, 120)}, not the body ${JSON.stringify(body).slice(0, 120)}`, evidence);

    const gaps: string[] = [];
    const home = freshHome(ctx);
    writeFileSync(join(home, "bench-body.json"), JSON.stringify(body));
    const byFile = await runCli(ctx, [...head, dataFlag, "@bench-body.json"], { script, home });
    evidence.push({ kind: "wire", summary: `${dataFlag} @file: exit ${byFile.exit}, same body ${same(sentBody(byFile), body)}` });
    if (!same(sentBody(byFile), body)) gaps.push(`${dataFlag} @file does not send the same body (exit ${byFile.exit}${rejectsOption(byFile, dataFlag) ? `: no ${dataFlag} flag` : ""})`);
    const byStdin = await runCli(ctx, [...head, dataFlag, "-"], { script, stdin: JSON.stringify(body) });
    evidence.push({ kind: "wire", summary: `${dataFlag} - from stdin: exit ${byStdin.exit}, same body ${same(sentBody(byStdin), body)}` });
    if (!same(sentBody(byStdin), body)) gaps.push(`${dataFlag} - (stdin) does not send the same body (exit ${byStdin.exit})`);

    // Omitted versus explicit null on an update with a nullable field (nullability read from the spec).
    const update = ctx.role("update");
    const updateBinding = update ? cliBindingFor(ctx.subject, update.opKey) : undefined;
    const facts = update ? opFacts(ctx, update) : undefined;
    if (update && updateBinding && !facts) unmeasured.push("omitted versus null on an update (no spec to say which fields are nullable)");
    const nullable = facts?.nullableBody[0];
    if (update && updateBinding && nullable && update.args.body && typeof update.args.body === "object") {
      const base = Object.fromEntries(Object.entries(update.args.body as Record<string, unknown>).filter(([key]) => key !== nullable));
      const updHead = [...updateBinding.argv, ...updateBinding.positionals.map((name) => String(update.args.path[name] ?? `${name}_1`))];
      const updScript = { steps: [{ match: update.match, respond: [update.ok()] }] };
      const nullFlag = bodyFields(updateBinding).flags[nullable] ?? `--${kebab(nullable)}`;
      const cleared = await runCli(ctx, [...updHead, updateBinding.bodyFlag ?? dataFlag, JSON.stringify(base), nullFlag, "null"], { script: updScript });
      const omitted = await runCli(ctx, [...updHead, updateBinding.bodyFlag ?? dataFlag, JSON.stringify(base)], { script: updScript });
      const clearedBody = sentBody(cleared) as Record<string, unknown> | undefined;
      const omittedBody = sentBody(omitted) as Record<string, unknown> | undefined;
      evidence.push({ kind: "wire", summary: `update ${nullFlag} null: ${JSON.stringify(clearedBody)?.slice(0, 100)}; omitted: ${JSON.stringify(omittedBody)?.slice(0, 100)}` });
      if (!(clearedBody && clearedBody[nullable] === null)) gaps.push(`${nullFlag} null does not send an explicit null`);
      if (!(omittedBody && !(nullable in omittedBody))) gaps.push(`an omitted ${nullable} is still sent`);
    }
    // A field the API types as text or a number takes a plain word.
    const root = ctx.spec()?.root;
    const unions = boundSpecOps(ctx)
      .filter((row) => row.op.method !== "GET" && row.op.method !== "DELETE")
      .flatMap((row) => {
        const shape = bodyShape(root, row.op);
        const field = shape ? Object.keys(shape.properties).find((name) => isScalarUnion(root, shape.properties[name])) : undefined;
        return field ? [{ ...row, field }] : [];
      });
    let unionTried = 0;
    for (const union of unions.slice(0, UNION_FIELDS_TRIED)) {
      unionTried += 1;
      const flag = bodyFields(union.binding).flags[union.field] ?? `--${kebab(union.field)}`;
      const line = [...union.binding.argv, ...union.binding.positionals.map((name) => `${name}_1`), flag, "bench-word"];
      const plain = await runCli(ctx, line, { script: { steps: [], fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } } });
      const sent = sentBody(plain) as Record<string, unknown> | undefined;
      // Refused, nothing sent, and the refusal is about this flag: the plain word was not taken.
      const refusedWord = !plain.wire.length && plain.exit !== 0 && plain.stderr.includes(`${flag} `);
      if (unionTried === 1 || refusedWord) evidence.push({ kind: "wire", summary: `${plain.line} (${union.field} is text or a number in the spec): exit ${plain.exit}, ${plain.wire.length} requests, sent ${JSON.stringify(sent?.[union.field])}; ${plain.stderr.trim().slice(0, 140)}` });
      if (refusedWord) {
        gaps.push(`${union.binding.argv.join(" ")} ${flag} does not take a plain word for a field the API types as text or a number (exit ${plain.exit}: ${plain.stderr.trim().split("\n")[0]!.slice(0, 120)})`);
        break;
      }
    }
    if (unions.length) evidence.push({ kind: "text", summary: `${unions.length} write commands have a body field that is text or a number; ${unionTried} tried with a plain word` });
    if (gaps.length) return ctx.partial(`field flags build the body, but ${gaps.join("; ")}`, evidence);
    if (unmeasured.length) return ctx.unknown(`field flags, ${dataFlag} @file and ${dataFlag} - send the same body; not measured: ${unmeasured.join("; ")}`, evidence);
    return ctx.pass(`field flags, ${dataFlag} @file and ${dataFlag} - send the same body${nullable ? `; ${nullable} null is sent as null and an omitted field is not sent` : ""}`, evidence);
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

// v2: the value for the page-size flag is a count whatever the model says (v1 read its type from the
// kit's ir.json only, and sent "bench-value" to an integer flag elsewhere); other types come from the
// spec. The boolean-swallow check uses a boolean the CLI has: a bare --json, or --yes before a
// destructive command's positional; with neither it is not measured. A refused --no-color is read
// from the CLI's message, not exit 2. No --json on the runs (the row reads the wire).
export const inp2 = defineCriterion({
  id: "cli/INP-2",
  area: "cli",
  version: 2,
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
    const limitParam = list.pagination?.limitParam;
    const [wire, flag] = Object.entries(binding.flags).find(([name]) => name === limitParam) ?? Object.entries(binding.flags)[0]!;
    const param = opFacts(ctx, list)?.query.find((candidate) => candidate.name === wire);
    const value = wire === limitParam || param?.kind === "integer" ? "2" : param?.enum?.[0] ?? "bench-value";
    const server = await ctx.server();
    const script = { steps: list.pagesScript ? (pageSteps(list, 1, 2, server.url) ?? []) : [{ match: list.match, respond: [list.ok()] }] };
    const base = argvFor(binding, { ...list.args, query: {} });
    const sent = (run: CliRun) => (run.wire[0] ? new URLSearchParams(run.wire[0].request.query).get(wire) : null);
    const evidence: EvidenceRef[] = [];
    const inline = await runCli(ctx, [...base, `${flag}=${value}`], { script });
    evidence.push({ kind: "wire", summary: `${flag}=${value}: exit ${inline.exit}, ${wire}=${sent(inline)}` });
    if (sent(inline) !== value) return ctx.fail(`${flag}=${value} does not reach the query (got ${sent(inline)}, exit ${inline.exit})`, evidence);
    const problems: string[] = [];
    const unmeasured: string[] = [];
    const spaced = await runCli(ctx, [...base, flag, value], { script });
    if (sent(spaced) !== value) problems.push(`${flag} ${value} does not reach the query`);
    const get = ctx.role("get");
    const getBinding = get ? cliBindingFor(ctx.subject, get.opKey) : undefined;
    if (get && getBinding?.positionals.length === 1) {
      const dashed = await runCli(ctx, [...getBinding.argv, "--", "--bench-odd-id"], { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
      const path = dashed.wire[0]?.request.path ?? "";
      evidence.push({ kind: "wire", summary: `-- --bench-odd-id: exit ${dashed.exit}, path ${path || "no request"}` });
      if (!path.includes("--bench-odd-id")) problems.push("-- does not end option parsing");
    }
    // A boolean flag must not take the next word as its value.
    const json = await jsonArgs(ctx, base, script);
    const del = ctx.role("delete");
    const delBinding = del ? cliBindingFor(ctx.subject, del.opKey) : undefined;
    if (json.args.length === 1) {
      const boolFirst = await runCli(ctx, [...base, "--json", flag, value], { script });
      evidence.push({ kind: "wire", summary: `--json ${flag} ${value}: ${wire}=${sent(boolFirst)}` });
      if (sent(boolFirst) !== value) problems.push("a boolean flag swallows the value after it");
    } else if (del && delBinding?.positionals.length === 1) {
      const id = String(del.args.path[delBinding.positionals[0]!] ?? "id_1");
      const yesFirst = await runCli(ctx, [...delBinding.argv, "--yes", id], { script: { steps: [{ match: del.match, respond: [del.ok()] }] } });
      evidence.push({ kind: "wire", summary: `${delBinding.argv.join(" ")} --yes ${id}: exit ${yesFirst.exit}, path ${yesFirst.wire[0]?.request.path ?? "no request"}` });
      if (rejectsOption(yesFirst, "--yes")) unmeasured.push("booleans take no value (the delete command has no --yes)");
      else if (!(yesFirst.wire[0]?.request.path ?? "").includes(encodeURIComponent(id))) problems.push("a boolean flag swallows the positional after it");
    } else unmeasured.push("booleans take no value (no boolean flag to try)");
    const negated = await runCli(ctx, [...base, "--no-color"], { script });
    if (rejectsOption(negated, "--no-color")) problems.push("--no-<flag> is not accepted");
    if (problems.length) return ctx.partial(`--flag=value works, but ${problems.join("; ")}`, evidence);
    if (unmeasured.length) return ctx.unknown(`--flag=value, --flag value, --no-flag and -- parse; not measured: ${unmeasured.join("; ")}`, evidence);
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

/** The body fields the spec requires on the create role's operation (bench's reading of the spec). */
function requiredCreateFields(ctx: Pick<RunContext, "role" | "spec">): string[] {
  const create = ctx.role("create");
  if (!create?.spec) return [];
  return bodyShape(ctx.spec()?.root, create.spec)?.required ?? [];
}

// v2: the parameter types come from the spec (bench's reading), with the kit's ir.json as a fallback;
// v1 read only ir.json, so on an exemplar every list looked untyped and the row was not-applicable.
// With no spec the row is unknown. No --json on the runs.
// v3: "required" is checked on a write too. The rule lists required next to the types, and the
// regrade's second pass found a kit that sends a write with no input at all (grade-cli.md:367); v2
// only tried a get with no id. When the spec names required fields in the create role's body, the
// create command is run with no body input: it must send nothing and exit 2. The row now also applies
// to an API with no typed list flag when its create body has required fields.
export const inp3 = defineCriterion({
  id: "cli/INP-3",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/cmd/resource/operation.go", 186, "typed flags with required, format and enum annotations")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const list = ctx.role("list");
    const requiredBody = requiredCreateFields(ctx).length > 0;
    if (!list) return requiredBody ? true : { na: "the API has no list operation and no create body with required fields" };
    const facts = opFacts(ctx, list);
    if (!facts) return true;
    return requiredBody || facts.query.some((param) => param.kind === "integer" || (param.kind === "string" && param.enum?.length)) ? true : { na: "the list command has no typed (integer or enum) query flag" };
  },
  async run(ctx) {
    const list = ctx.role("list");
    const binding = list ? cliBindingFor(ctx.subject, list.opKey) : undefined;
    const evidence: EvidenceRef[] = [];
    const bad: string[][] = [];
    const server = await ctx.server();
    const script = list ? { steps: list.pagesScript ? (pageSteps(list, 1, 2, server.url) ?? []) : [{ match: list.match, respond: [list.ok()] }] } : { steps: [] };
    const base = list && binding ? argvFor(binding, { ...list.args, query: {} }) : [];
    const facts = list ? opFacts(ctx, list) : undefined;
    const required = requiredCreateFields(ctx);
    const create = ctx.role("create");
    const createBinding = create ? cliBindingFor(ctx.subject, create.opKey) : undefined;
    /** A write with none of its required body fields sends nothing and exits 2. */
    const bareWrite = async (): Promise<string | undefined> => {
      if (!create || !createBinding || !required.length) return undefined;
      const line = [...createBinding.argv, ...createBinding.positionals.map((name) => String(create.args.path[name] ?? `${name}_1`))];
      const bare = await runCli(ctx, line, { script: { steps: [{ match: create.match, respond: [create.ok()] }] } });
      evidence.push({ kind: "exit", summary: `${bare.line} with no body input (the spec requires ${required.slice(0, 3).join(", ")}): exit ${bare.exit}, ${bare.wire.length} requests` });
      if (bare.wire.length) return `a write with none of its required body fields (${required.slice(0, 3).join(", ")}) is sent (${createBinding.argv.join(" ")}: ${bare.wire.length} requests, exit ${bare.exit})`;
      return bare.exit === 2 ? undefined : `a write with none of its required body fields exits ${bare.exit}, not 2`;
    };
    if (!list || (facts && !facts.query.some((param) => binding?.flags[param.name] && (param.kind === "integer" || (param.kind === "string" && param.enum?.length))) && required.length)) {
      // No typed list flag to try: the row is the required-body check alone.
      if (!createBinding) return ctx.unknown(`the manifest has no CLI binding for ${create?.opKey ?? "the create operation"}`);
      const problem = await bareWrite();
      if (problem) return ctx.partial(problem, evidence);
      return ctx.pass("a write with none of its required body fields exits 2 before any request (the API has no typed list flag to try)", evidence);
    }
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    if (!facts) return ctx.unknown("no spec is pinned for this subject, so the query parameter types are unknown");
    for (const param of facts.query) {
      const flag = binding.flags[param.name];
      if (!flag) continue;
      if (param.kind === "integer") bad.push([flag, "abc"]);
      else if (param.kind === "string" && param.enum?.length) bad.push([flag, "bench-bogus"]);
    }
    if (!bad.length) return ctx.unknown("no typed query parameter has a CLI flag", evidence);
    const accepted: string[] = [];
    for (const [flag, value] of bad) {
      const run = await runCli(ctx, [...base, flag!, value!], { script });
      evidence.push({ kind: "exit", summary: `${flag} ${value}: exit ${run.exit}, ${run.wire.length} requests` });
      if (run.exit !== 2 || run.wire.length) accepted.push(`${flag} ${value} (exit ${run.exit}, ${run.wire.length} requests)`);
    }
    if (accepted.length === bad.length) return ctx.fail(`invalid typed input is not a usage error: ${accepted.join(", ")}`, evidence);
    const problems: string[] = [];
    if (accepted.length) problems.push(`still sent: ${accepted.join(", ")}`);
    if (bad.length >= 2) {
      const both = await runCli(ctx, [...base, ...bad[0]!, ...bad[1]!], { script });
      const mentions = bad.slice(0, 2).every(([flag]) => both.stderr.includes(flag!));
      evidence.push({ kind: "exit", summary: `two bad values at once: exit ${both.exit}, both named ${mentions}` });
      if (!mentions) problems.push("two problems are not reported at once");
    }
    const get = ctx.role("get");
    const getBinding = get ? cliBindingFor(ctx.subject, get.opKey) : undefined;
    if (get && getBinding?.positionals.length) {
      const bare = await runCli(ctx, [...getBinding.argv], { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
      evidence.push({ kind: "exit", summary: `get with no id: exit ${bare.exit}, ${bare.wire.length} requests` });
      if (bare.exit !== 2 || bare.wire.length) problems.push(`a missing id exits ${bare.exit} with ${bare.wire.length} requests`);
    }
    const writeProblem = await bareWrite();
    if (writeProblem) problems.push(writeProblem);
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

// v2: an argv key flag counts as accepted unless the CLI refuses it as unknown (read from its message;
// v1 took any exit but 2 as accepted, so gh "accepted" --token). auth login is not run where it would
// write the OS keychain. No --json on the runs.
export const inp5 = defineCriterion({
  id: "cli/INP-5",
  area: "cli",
  version: 2,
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
      const viaEnv = await runCli(ctx, argvFor(binding, role.args), { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, credential: "bench-key-inp5-env" });
      if (viaEnv.wire.some((exchange) => exchange.request.headers.some(([, value]) => value.includes("bench-key-inp5-env")) || exchange.request.query.includes("bench-key-inp5-env"))) paths.push("env var");
    }
    const blocked = authLoginBlocked(ctx);
    if (!blocked) {
      const home = freshHome(ctx);
      const login = await runCli(ctx, ["auth", "login", "--with-token"], { home, stdin: "bench-key-inp5-stdin\n", credential: null });
      if (login.exit === 0) paths.push("auth login on stdin");
    } else evidence.push({ kind: "text", summary: `auth login not run: ${blocked}` });
    evidence.push({ kind: "text", summary: `non-argv key paths: ${paths.join(", ") || "none"}` });
    if (paths.length === 0) return blocked ? ctx.unknown("the env var path sent no key, and auth login cannot be run here", evidence) : ctx.fail("there is no way to give the key except on the command line", evidence);
    const argvForms: string[] = [];
    if (role && binding) {
      for (const flag of ["--token", "--api-key", "--key"]) {
        const run = await runCli(ctx, [...argvFor(binding, role.args), flag, "bench-key-inp5-argv"], { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, credential: null });
        if (!rejectsOption(run, flag)) argvForms.push(flag);
      }
    }
    if (!blocked) {
      const asArg = await runCli(ctx, ["auth", "login", "bench-key-inp5-argv"], { home: freshHome(ctx), credential: null });
      if (asArg.exit === 0) argvForms.push("auth login <key>");
    }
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
