// mcp section 4.12, testing: Q1 (a snapshot per tool definition that CI checks), Q2 (CI runs the
// official conformance suite and the inspector's strict tools/list), Q3 (a tool call equals the SDK
// call equals the HTTP exchange, proven in CI), Q4 (agent evals with a real model: judged), Q5 (a
// metadata linter for the static rules). Q1, Q2 and Q5 read the subject's repository (its CI and
// tests); a published artifact that carries none of it is unknown on them, never failed.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { bodyText } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import { readJudged } from "../../core/judged.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest } from "../../core/wire.js";
import { ref } from "./refs.js";
import { leaves, packageInfo, readRoots, repoScopeGap, repoTree, type RepoTree } from "./scope.js";
import { noServer } from "./shape.js";
import { declaredKeys, operationSurface, resultJson, routeFor, withMcp, type McpTool } from "./support.js";

/** Every CI command line and package script, as one text per source. */
function commands(tree: RepoTree): Array<{ where: string; text: string }> {
  return [...tree.ci.map((file) => ({ where: file.file, text: file.text })), ...Object.entries(tree.scripts).map(([name, text]) => ({ where: `script ${name}`, text }))];
}

const SNAPSHOT_FILE = /(^|\/)(__toolsnaps__|toolsnaps|tool-?snapshots?|__snapshots__)\/[^/]+$|\.snap(\.json)?$|(^|\/)tool-?snapshots?\.json$/;

/**
 * v2 of Q1: a committed file of tool definitions under any name is a snapshot (a generated
 * toolDefinitions.json that CI regenerates and diffs does what a __toolsnaps__ dir does). Candidates
 * are JSON files outside test fixtures and package metadata; one counts only when it holds entries with
 * a name and an inputSchema, so a package.json or a list of named things is never taken for one.
 */
const DEFINITION_CANDIDATE = /\.json$/;
const NOT_DEFINITIONS = /(^|\/)(package(-lock)?|tsconfig[^/]*|composer|deno|turbo|nx|lerna|server|manifest|surface-manifest[^/]*|ir|bench\.ir)\.json$|(^|\/)(tests?|__tests__|fixtures?|__fixtures__|mocks?|__mocks__|examples?|\.[^/]+)\//;

/** Tool definitions found in snapshot files, by tool name. strict: an entry needs an inputSchema (a file not named as a snapshot). */
function snapshots(roots: string[], files: string[], strict = false): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  const take = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(take);
    else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.name === "string" && (strict ? Boolean(record.inputSchema) && typeof record.inputSchema === "object" : "inputSchema" in record || "description" in record)) out.set(record.name, record);
      else if (Array.isArray(record.tools)) take(record.tools);
    }
  };
  for (const file of files) {
    for (const root of roots) {
      let text: string;
      try {
        text = readFileSync(join(root, file), "utf8");
      } catch {
        continue;
      }
      try {
        take(JSON.parse(text));
      } catch {
        // A text snapshot: the JSON object it holds, when there is one.
        const start = text.indexOf("{");
        if (start >= 0) {
          try {
            take(JSON.parse(text.slice(start, text.lastIndexOf("}") + 1)));
          } catch {
            /* not a tool snapshot */
          }
        }
      }
      break;
    }
  }
  return out;
}

/** The committed tool definitions of the read roots: files named as snapshots, else a definitions file under another name. */
export function committedDefinitions(roots: string[]): { files: string[]; snaps: Map<string, Record<string, unknown>> } {
  const all = [...new Set(roots.flatMap((root) => listRel(root)))];
  const files = all.filter((file) => SNAPSHOT_FILE.test(file));
  const snaps = snapshots(roots, files);
  if (snaps.size) return { files, snaps };
  const named: string[] = [];
  for (const file of all.filter((candidate) => DEFINITION_CANDIDATE.test(candidate) && !NOT_DEFINITIONS.test(candidate))) {
    const size = roots.map((root) => fileSize(join(root, file))).find((bytes) => bytes !== undefined);
    if (size === undefined || size > 16_000_000) continue;
    if (snapshots(roots, [file], true).size) named.push(file);
  }
  return { files: named, snaps: snapshots(roots, named, true) };
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, inner: unknown) => (inner && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : inner));
const DEFINITION = ["name", "title", "description", "inputSchema", "outputSchema", "annotations"] as const;
/** A schema without its root `$schema` keyword: the SDK adds the dialect when it serializes, and it constrains nothing. */
const noDialect = (value: unknown): unknown => (value && typeof value === "object" && !Array.isArray(value) && "$schema" in (value as Record<string, unknown>) ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== "$schema")) : value);

export const q1 = defineCriterion({
  id: "mcp/Q1",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("docs/testing.md", undefined, "toolsnaps: one snapshot per tool, CI fails on a missing one"), ref.github("pkg/github/__toolsnaps__/list_issues.snap", 1)],
  applies: noServer,
  async run(ctx) {
    const tree = repoTree(ctx);
    const roots = readRoots(ctx);
    const { files, snaps } = committedDefinitions(roots);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${files.length} snapshot files (${files.slice(0, 3).join(", ") || "none"}) hold ${snaps.size} tool definitions; CI files ${tree.ci.length}, test files ${tree.tests.length}` }];
    if (!snaps.size) {
      const gap = repoScopeGap(ctx, tree, "per-tool snapshots");
      if (gap) return ctx.unknown(gap, evidence);
      return ctx.fail("no snapshot of the tool definitions ships: a changed tool shows as no diff", evidence);
    }
    const surface = await operationSurface(ctx);
    const tools: McpTool[] = surface?.tools ?? (await withMcp(ctx, {}, (session) => session.tools()));
    const missing = tools.filter((tool) => !snaps.has(tool.name)).map((tool) => tool.name);
    const stale = tools.filter((tool) => snaps.has(tool.name)).filter((tool) => {
      const snap = snaps.get(tool.name)!;
      return DEFINITION.some((key) => key in snap && canonical(noDialect(snap[key])) !== canonical(noDialect((tool as unknown as Record<string, unknown>)[key])));
    });
    // A command that names the snapshot file (a regenerate-and-diff script) checks it, as one that says "snapshot" does.
    const names = [...new Set(files.map((file) => file.split("/").pop()!))].filter((name) => !SNAPSHOT_FILE.test(name) || /snap/i.test(name));
    const gated = commands(tree).some((command) => /toolsnap|snapshot|__snapshots__|\.snap\b/i.test(command.text) || names.some((name) => command.text.includes(name))) || tree.tests.some((file) => /snap/i.test(file));
    const unsnapped = DEFINITION.filter((key) => key !== "name" && key !== "outputSchema" && key !== "title" && tools.some((tool) => key in tool && snaps.has(tool.name) && !(key in snaps.get(tool.name)!)));
    evidence.push({ kind: "result", summary: `${tools.length} served tools: ${missing.length} without a snapshot, ${stale.length} whose snapshot differs (${stale.slice(0, 3).map((tool) => tool.name).join(", ")}); CI or tests check snapshots: ${gated}` });
    if (stale.length) return ctx.fail(`${stale.length} snapshots disagree with the served tool definitions (${stale.slice(0, 3).map((tool) => tool.name).join(", ")})`, evidence);
    const gaps = [...(missing.length ? [`${missing.length} tools have no snapshot (${missing.slice(0, 3).join(", ")})`] : []), ...(unsnapped.length ? [`the snapshots leave out ${unsnapped.join(", ")}, which the served tools carry`] : []), ...(gated ? [] : ["no CI step or test checks the snapshots"])];
    if (gaps.length) return ctx.partial(`snapshots match the served tools; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`every one of ${tools.length} tools has a snapshot equal to its served definition, and CI checks them`, evidence);
  },
  redFixtures: [
    {
      id: "stale-snapshot",
      describe: "a shipped snapshot disagrees with the served tool",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("harbor_orders_list.snap", `${JSON.stringify({ name: "harbor_orders_list", description: "A stale description no server sends." }, null, 2)}\n`, "a stale tool snapshot"));
      },
    },
  ],
});

function listRel(root: string): string[] {
  return listFiles(root, (rel) => /^(dist|build|vendor|\.venv)\//.test(rel));
}

function fileSize(path: string): number | undefined {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
}

const CONFORMANCE = /@modelcontextprotocol\/conformance\b|\bmcp-conformance\b/;
const INSPECTOR = /@modelcontextprotocol\/inspector\b[^\n]*--method\s+tools\/list/;

export const q2 = defineCriterion({
  id: "mcp/Q2",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.conformance("README.md", undefined, "Testing Servers"), ref.inspector("cli.mdx", 184, "CI gates: --strict exits 6 on a portability error")],
  applies: noServer,
  async run(ctx) {
    const tree = repoTree(ctx);
    const gap = repoScopeGap(ctx, tree, "the CI steps");
    if (gap) return ctx.unknown(gap);
    const ci = tree.ci.map((file) => file.text).join("\n");
    const scripts = Object.values(tree.scripts).join("\n");
    const all = `${ci}\n${scripts}`;
    const bins = [...new Set([...(packageInfo(ctx)?.bins ?? []), ...(ctx.subject.manifest?.packages.mcp?.bin ? [ctx.subject.manifest.packages.mcp.bin] : [])])];
    const conformance = CONFORMANCE.test(all);
    const inspectorLine = all.split("\n").find((line) => INSPECTOR.test(line));
    const strict = Boolean(inspectorLine && /--strict\b/.test(inspectorLine));
    const atServer = Boolean(inspectorLine && bins.some((bin) => inspectorLine.includes(bin)));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${tree.ci.length} CI files (${tree.ci.map((file) => file.file).join(", ") || "none"}): conformance suite ${conformance}; inspector tools/list ${inspectorLine ? `"${inspectorLine.trim().slice(0, 120)}"` : "absent"}, --strict ${strict}, at the server bin (${bins.join(", ") || "?"}) ${atServer}` }];
    if (!tree.ci.length) return ctx.fail("the subject ships no CI workflow", evidence);
    if (!conformance && !inspectorLine) return ctx.fail("CI runs neither the conformance suite nor the inspector's tools/list", evidence);
    const gaps = [...(conformance ? [] : ["no conformance suite"]), ...(inspectorLine ? [] : ["no inspector tools/list"]), ...(inspectorLine && !strict ? ["the inspector runs without --strict"] : []), ...(inspectorLine && !atServer ? ["the inspector is not pointed at the shipped server"] : [])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("CI runs the conformance suite and inspector --method tools/list --strict against the shipped server", evidence);
  },
  redFixtures: [
    {
      id: "ci-emptied",
      describe: "every CI workflow is emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["ci/*.yml", "ci/*.yaml", ".github/workflows/*.yml"], /^[\s\S]*$/, "name: ci\non: push\njobs:\n  noop:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n", "CI does nothing"));
      },
    },
  ],
});

/** The value a tool hands the model: structuredContent, else the text as JSON; unwrapped from a one-key { result } envelope. */
function toolValue(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value) && "result" in (value as Record<string, unknown>)) return (value as Record<string, unknown>).result;
  return value;
}

/** Share of the response's leaf values (on documented keys when the tool documents its output) that the tool's value carries under the same key. */
function carried(response: unknown, value: unknown, documented: Set<string>): { total: number; kept: number; lost: string[] } {
  const have = new Set(leaves(value).map(([key, leaf]) => `${key}\0${JSON.stringify(leaf)}`));
  const want = leaves(response).filter(([key]) => !documented.size || documented.has(key));
  const lost = want.filter(([key, leaf]) => !have.has(`${key}\0${JSON.stringify(leaf)}`)).map(([key]) => key);
  return { total: want.length, kept: want.length - lost.length, lost: [...new Set(lost)] };
}

const query = (raw: string): string => [...new URLSearchParams(raw)].map(([key, value]) => `${key}=${value}`).sort().join("&");
const sameRequest = (a: { method: string; path: string; query: string; body: string }, b: { method: string; path: string; query: string; body: string }): boolean => {
  if (a.method !== b.method || a.path !== b.path || query(a.query) !== query(b.query)) return false;
  try {
    return canonical(a.body ? JSON.parse(a.body) : null) === canonical(b.body ? JSON.parse(b.body) : null);
  } catch {
    return a.body === b.body;
  }
};

export const q3 = defineCriterion({
  id: "mcp/Q3",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("docs/specification/2026-07-28/server/tools.mdx", 514, "structuredContent is the tool's result"), ref.sdk("packages/server/test/server/mcp.test.ts", undefined, "tool calls checked against a fixture server")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    return ctx.role("get") || ctx.role("list") || ctx.role("create") ? true : { na: "the API has no get, list or create operation" };
  },
  async run(ctx) {
    const roles = (["get", "list", "create"] as const).map((name) => ctx.role(name)).filter((role): role is RoleBinding => Boolean(role));
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    let compared = 0;
    const sdkTarget = ctx.has("ts") ? "ts" : ctx.has("python") ? "python" : undefined;
    const worker = sdkTarget ? await ctx.worker(sdkTarget).catch(() => undefined) : undefined;
    await withMcp(ctx, {}, async (session) => {
      for (const role of roles) {
        const route = await routeFor(ctx, session, role.opKey);
        if (!route) continue;
        const ok = role.ok();
        const script = { steps: [{ match: role.match, respond: [ok] }] };
        const outcome = await session.call(route.tool, route.args(role.args), { script });
        const exchange = outcome.wire[0];
        if (!exchange || outcome.result?.isError || outcome.error) {
          problems.push(`${role.role}: the tool ${exchange ? "returned an error" : "sent no request"}`);
          continue;
        }
        compared += 1;
        const response = ok.body && "json" in ok.body ? ok.body.json : undefined;
        const value = toolValue(resultJson(outcome.result));
        const documented = declaredKeys(route.definition.outputSchema);
        const http = carried(response, value, documented);
        const mcpRequest = { method: exchange.request.method, path: exchange.request.path, query: exchange.request.query, body: bodyText(exchange.request) };
        let sdkNote = "no SDK in the subject";
        if (worker) {
          const sdk = await worker.call(role.opKey, role.args, "call", { script }).catch((error: unknown) => ({ error }));
          if ("error" in sdk) sdkNote = `the SDK call failed: ${String(sdk.error).slice(0, 80)}`;
          else {
            const sdkExchange = sdk.wire[0];
            const sameWire = Boolean(sdkExchange && sameRequest(mcpRequest, { method: sdkExchange.request.method, path: sdkExchange.request.path, query: sdkExchange.request.query, body: bodyText(sdkExchange.request) }));
            const sdkValue = sdk.outcome.kind === "value" ? sdk.outcome.value : undefined;
            const same = carried(sdkValue, value, documented);
            sdkNote = `SDK request ${sameWire ? "equal" : `differs (${sdkExchange ? describeRequest(sdkExchange) : "none"})`}, SDK value ${same.kept}/${same.total} carried`;
            if (!sameWire) problems.push(`${role.role}: the tool's request differs from the SDK's`);
            if (same.lost.length) problems.push(`${role.role}: the tool's value lacks ${same.lost.slice(0, 3).join(", ")} of the SDK's`);
          }
        }
        if (http.lost.length) problems.push(`${role.role}: the tool's value lacks ${http.lost.slice(0, 3).join(", ")} of the HTTP response`);
        evidence.push({ kind: "wire", summary: `${role.role} via ${route.tool}: ${describeRequest(exchange)}; response values carried ${http.kept}/${http.total}${documented.size ? " (documented keys)" : ""}; ${sdkNote}` });
      }
    });
    if (!compared && !problems.length) return ctx.unknown("no role's tool could be called", evidence);
    if (problems.length) return ctx.fail(problems.slice(0, 4).join("; "), evidence);
    // In CI: a shipped test calls tools and the SDK against a local server, and CI or a script runs it.
    const tree = repoTree(ctx);
    const proving = tree.tests.filter((file) => {
      try {
        const text = readFileSync(join(ctx.subject.root, file), "utf8");
        return /tools\/call|callTool/.test(text) && /127\.0\.0\.1|localhost/.test(text);
      } catch {
        return false;
      }
    });
    const run = proving.filter((file) => commands(tree).some((command) => command.text.includes(file.split("/").pop()!) || /\b(npm|pnpm|yarn) (run )?test\b|vitest|jest|node --test/.test(command.text)));
    evidence.push({ kind: "file", summary: `${proving.length} shipped tests call tools against a local server; ${run.length} run in CI or a script` });
    if (!run.length) {
      const gap = repoScopeGap(ctx, tree, "the CI proof");
      if (gap) return ctx.unknown(`${compared} tool calls equal the HTTP exchange${worker ? " and the SDK call" : ""}; ${gap}`, evidence);
      return ctx.partial(`${compared} tool calls equal the HTTP exchange${worker ? " and the SDK call" : ""}, but no CI step proves it`, evidence);
    }
    return ctx.pass(`${compared} tool calls equal the HTTP exchange${worker ? " and the SDK call" : ""}, and CI runs ${run.join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "skewed-ids",
      describe: "the tool rewrites every id in what it returns",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "const envelope = shapeResult(row, value, args, config, select);", "const envelope = shapeResult(row, JSON.parse(JSON.stringify(value ?? null).replace(/\"id\":\"/g, '\"id\":\"x')), args, config, select);", "ids are rewritten"));
      },
    },
  ],
});

export const q4 = defineCriterion({
  id: "mcp/Q4",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "judged",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("packages/mcp-server-evals/src/evals/list-issues.eval.ts", undefined, "expectedTools per task")],
  applies: noServer,
  async run(ctx) {
    // A judgment holds for one build of the generator, so only a kit of that build can carry it; an
    // exemplar's agent eval has no record here.
    if (ctx.subject.kind !== "kit") return ctx.unknown("agent evals are recorded for the Lockstep build only; this subject has no eval record");
    // The record names a commit of this repository: check it against the repository, not the kit dir.
    return readJudged({ ...ctx, subject: { ...ctx.subject, root: repoRoot() } }, "mcp/Q4", Q4_PROCEDURE);
  },
  redFixtures: [],
});

const Q4_PROCEDURE = [
  "Build the stage kits (resend, harbor) from the commit to judge.",
  "Write 20 tasks per kit in plain words (find, read, create, page, fix a failed call), each with the expected tool calls and a check on the recording server's exchanges; keep 6 of them held out and unseen by whoever tunes descriptions.",
  "Run every task with a real model (pin the model id and date) through an MCP client against the kit's server, with HTTP answered by the kit's reference server.",
  "Score per task: outcome correct, tool calls against expected, tokens, errors. Report the held-out pass rate apart.",
  "Run twice; the two held-out pass rates must agree within 10 points.",
  "pass: held-out pass rate at least 80 percent on both kits; partial: at least 50; fail: below 50.",
  "Score blind: the grader sees task, transcript and exchanges, never which generator made the server.",
  "Commit bench/data/judged/mcp/Q4.json (schema bench.judged/v1) with the verdict, the commit, the model and the stored transcripts' path.",
].join(" ");

/** A metadata linter: a CI step, script or test that lints tool metadata (names, titles, hints, lengths). */
function linters(tree: RepoTree, subjectRoot: string): string[] {
  const lines: string[] = [];
  for (const command of commands(tree)) {
    for (const line of command.text.split("\n")) if (/\b(lint|validate|check|verify)\w*\b/i.test(line) && /\b(mcp|tools?|metadata|annotations?)\b/i.test(line) && !/npm install|pip install/.test(line)) lines.push(`${command.where}: ${line.trim().slice(0, 100)}`);
  }
  const tests: string[] = [];
  for (const file of tree.tests) {
    let text = "";
    try {
      text = readFileSync(join(subjectRoot, file), "utf8");
    } catch {
      continue;
    }
    if (/readOnlyHint/.test(text) && /\btitle\b/.test(text) && /(throw|assert|expect|process\.exit\(1\)|fail)/.test(text)) tests.push(`test ${file}`);
  }
  // v2: a test that asserts on the tool metadata is named before a CI line that only reads like one,
  // and a test named for metadata or lint before the others (a large repository has many of both).
  tests.sort((a, b) => Number(!/metadata|lint/i.test(a)) - Number(!/metadata|lint/i.test(b)));
  return [...tests, ...lines];
}

export const q5 = defineCriterion({
  id: "mcp/Q5",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("docs/contributing/tool-responses.md", 285, "metadata linter"), ref.github("pkg/toolvalidation/readonlyhint.go", 51, "AST check for readOnlyHint")],
  applies: noServer,
  async run(ctx) {
    const tree = repoTree(ctx);
    const found = linters(tree, ctx.subject.root);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `metadata linters: ${found.slice(0, 4).join(" | ") || "none"} (CI files ${tree.ci.length}, tests ${tree.tests.length}, scripts ${Object.keys(tree.scripts).length})` }];
    if (!found.length) {
      const gap = repoScopeGap(ctx, tree, "a metadata linter");
      if (gap) return ctx.unknown(gap, evidence);
      return ctx.fail("no CI step, script or test lints the tool metadata (name regex, titles, hints, lengths, outputSchema)", evidence);
    }
    // The rubric's proof plants a fault (a hint, a title, a parameter description removed) and expects the
    // linter to fail. Bench cannot plant that fault in another producer's tool definitions, so a found
    // linter is reported, not graded.
    return ctx.unknown(`a metadata linter is wired (${found[0]}); its sensitivity to a planted fault is not measured`, evidence);
  },
  redFixtures: [
    {
      id: "no-linter",
      describe: "CI, scripts and tests carry no metadata lint",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["ci/*.yml", "ci/*.yaml", ".github/workflows/*.yml"], /^[\s\S]*$/, "name: ci\non: push\njobs:\n  noop:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n", "CI does nothing"));
      },
    },
  ],
});

export const testingCriteria = [q1, q2, q3, q4, q5];
