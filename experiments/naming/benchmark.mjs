#!/usr/bin/env node
// Name agreement between a generated kit and the SDK a company actually ships.
//
//   node experiments/naming/benchmark.mjs --specs <dir> --label after [--dist dist] [--nesting nested]
//   node experiments/naming/benchmark.mjs --table            # rebuild RESULTS.md from results/*.json
//
// --dist points at a built lockstep (default: this checkout's dist). Point it
// at a build of main to measure "before". Nothing here calls a network.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

/** api id, spec file inside --specs, and where the SDK's names come from. */
const APIS = [
  { id: "resend", spec: "resend.yaml", truth: "file" },
  { id: "stripe", spec: "stripe.json", truth: "file" },
  { id: "openai", spec: "openai.yaml", truth: "file" },
  { id: "anthropic", spec: "anthropic.spec", truth: "file" },
  { id: "polar", spec: "polar.json", truth: "file" },
  { id: "twilio", spec: "twilio.json", truth: "file" },
  // These two SDKs take their method names from the spec by a published rule,
  // so the truth is derived from the spec instead of read from a package.
  { id: "github", spec: "github.json", truth: "octokit" },
  { id: "slack", spec: "slack.json", truth: "slack" },
];

const normRoute = (path) => path.replace(/\{[^}]+\}/g, "{}").replace(/\/+$/, "") || "/";
const fold = (name) => name.toLowerCase().replace(/[._\-/]/g, "");
const tokens = (name) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase().replace(/(ies)$/, "y").replace(/([^s])s$/, "$1"));
const camel = (text) => text.replace(/[-_]+([A-Za-z0-9])/g, (_, ch) => ch.toUpperCase());

function derivedTruth(kind, rows) {
  if (kind === "octokit") {
    // @octokit/plugin-rest-endpoint-methods: operationId `scope/kebab-name` is `octokit.rest.scope.camelName`.
    return {
      sdk: "@octokit/rest",
      family: "handwritten names, spec-derived",
      how: "operationId scope/name, the rule octokit generates its endpoint methods by",
      rows: rows.filter((row) => row.operationId.includes("/")).map((row) => {
        const [scope, name] = row.operationId.split("/");
        return { method: row.method, route: normRoute(row.path), name: `${camel(scope)}.${camel(name)}` };
      }),
    };
  }
  // @slack/web-api: the Web API method `admin.users.setRegular` is `client.admin.users.setRegular`.
  return {
    sdk: "@slack/web-api",
    family: "handwritten names, spec-derived",
    how: "the Web API method name in the route, which the SDK mirrors member for member",
    rows: rows.map((row) => ({ method: row.method, route: normRoute(row.path), name: row.path.replace(/^\//, "") })),
  };
}

const VERB_SYNONYMS = [
  ["get", "retrieve", "fetch", "read"],
  ["delete", "del", "remove", "destroy"],
  ["list", "all"],
  ["create", "add", "insert", "new"],
  ["update", "modify", "edit", "set"],
];
const sameVerb = (left, right) => left === right || VERB_SYNONYMS.some((group) => group.includes(left) && group.includes(right));

/** Why a generated name and an SDK name differ. First match wins. */
function categorize(ours, theirs) {
  if (fold(ours) === fold(theirs)) return "nesting only: same words, the SDK splits the chain differently";
  const a = ours.split(".");
  const b = theirs.split(".");
  const methodA = a.at(-1);
  const methodB = b.at(-1);
  if (fold(a.slice(0, -1).join(".")) === fold(b.slice(0, -1).join(".")) && sameVerb(methodA.toLowerCase(), methodB.toLowerCase())) {
    return "verb vocabulary: same resource, the SDK prefers another word for the same verb";
  }
  const ta = tokens(ours).sort().join(" ");
  const tb = tokens(theirs).sort().join(" ");
  if (ta === tb) return "word order: same words, sub-resource is a method here and a namespace there (or the reverse)";
  const setB = new Set(tokens(theirs));
  const setA = new Set(tokens(ours));
  const extra = [...setA].filter((word) => !setB.has(word));
  const missing = [...setB].filter((word) => !setA.has(word));
  if (!missing.length && extra.length) return "SDK is shorter: it drops a path segment or a tenant prefix we keep";
  if (missing.length && !extra.length) return "SDK is longer: it adds words the route and operationId do not carry";
  if (fold(methodA) === fold(methodB)) return "resource grouping: same method, the SDK files it under another resource";
  return "different words: the SDK's name is not derivable from the route or the operationId";
}

/**
 * A last rung of the engine's collision ladder (it tags those, so builds with
 * `lockstep names` count them exactly), an underscore, or a bare HTTP verb the
 * route itself does not end in (`/outbound_payments/{id}/post` is a real `post`).
 */
const isFallback = (name, path, ladder = false) => {
  const member = name.split(".").at(-1);
  if (ladder || /_/.test(name)) return true;
  return /^(post|put|patch)$/.test(member) && !path.replace(/\/+$/, "").toLowerCase().endsWith(`/${member}`);
};

async function run() {
  const specs = resolve(flag("--specs") ?? "experiments/corpus/snapshots");
  const dist = resolve(flag("--dist") ?? join(here, "../../dist"));
  const label = flag("--label") ?? "after";
  const nesting = flag("--nesting");
  const load = (file) => import(pathToFileURL(join(dist, "src", file)).href);
  const { parseOpenApi } = await load("parse.js");
  const { buildSurfacePlan } = await load("generate.js");
  const report = existsSync(join(dist, "src/naming/report.js")) ? await load("naming/report.js") : undefined;
  const out = { label, dist: flag("--dist") ?? "dist", nesting: nesting ?? (report ? "flat" : "n/a"), apis: [] };
  for (const api of APIS) {
    const file = join(specs, api.spec);
    if (!existsSync(file)) {
      console.error(`skip ${api.id}: ${file} not found`);
      continue;
    }
    let ir;
    try {
      ir = parseOpenApi(file, readFileSync(file, "utf8"));
    } catch (error) {
      out.apis.push({ id: api.id, error: String(error.message ?? error).slice(0, 200) });
      console.error(`${api.id}: parse failed: ${String(error.message ?? error).slice(0, 120)}`);
      continue;
    }
    let rows;
    if (report) {
      const built = report.buildNamesReport(ir, nesting ? { naming: { names: { nesting } } } : {});
      rows = built.rows.map((row) => ({
        method: row.httpMethod,
        path: row.path,
        operationId: row.operationId,
        name: row.emitted.ts,
        ladder: row.rule.adjusted.includes("collision.fallback"),
      }));
    } else {
      rows = buildSurfacePlan(ir).operations.map((row) => ({
        method: row.method,
        path: row.path,
        operationId: row.operationId,
        name: `${row.semantic.ts.resource}.${row.semantic.ts.method}`,
      }));
    }
    const truth = api.truth === "file" ? JSON.parse(readFileSync(join(here, "truth", `${api.id}.json`), "utf8")) : derivedTruth(api.truth, rows);
    const byRoute = new Map();
    for (const row of truth.rows) {
      const key = `${row.method} ${row.route}`;
      byRoute.set(key, [...(byRoute.get(key) ?? []), row.name]);
    }
    const pairs = [];
    for (const row of rows) {
      const names = byRoute.get(`${row.method} ${normRoute(row.path)}`);
      if (!names) continue;
      const exact = names.includes(row.name);
      const words = names.some((name) => fold(name) === fold(row.name));
      const best = names.find((name) => fold(name) === fold(row.name)) ?? names[0];
      pairs.push({ method: row.method, path: row.path, ours: row.name, sdk: names, exact, words, ...(words ? {} : { category: categorize(row.name, best) }) });
    }
    const categories = {};
    for (const pair of pairs) if (pair.category) categories[pair.category] = (categories[pair.category] ?? 0) + 1;
    const entry = {
      id: api.id,
      sdk: `${truth.sdk}${truth.version ? ` ${truth.version}` : ""}`,
      family: truth.family,
      how: truth.how,
      operations: rows.length,
      sdkOperations: truth.rows.length,
      joined: pairs.length,
      exact: pairs.filter((pair) => pair.exact).length,
      words: pairs.filter((pair) => pair.words).length,
      fallbacks: rows.filter((row) => isFallback(row.name, row.path, row.ladder)).map((row) => row.name),
      categories,
      // Agreeing pairs are counted above; only the disagreements are worth reading.
      disagreements: label === "before" ? [] : pairs.filter((pair) => !pair.words),
    };
    out.apis.push(entry);
    console.log(`${api.id.padEnd(10)} ops ${String(entry.operations).padStart(5)}  joined ${String(entry.joined).padStart(4)}  exact ${String(entry.exact).padStart(4)}  words ${String(entry.words).padStart(4)}  fallbacks ${entry.fallbacks.length}`);
  }
  mkdirSync(join(here, "results"), { recursive: true });
  writeFileSync(join(here, "results", `${label}.json`), `${JSON.stringify(out, null, 1)}\n`);
}

const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "n/a");

function table() {
  const dir = join(here, "results");
  const runs = Object.fromEntries(readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => [name.replace(/\.json$/, ""), JSON.parse(readFileSync(join(dir, name), "utf8"))]));
  const order = ["before", "after", "after-nested"].filter((label) => runs[label]);
  const ids = [...new Set(order.flatMap((label) => runs[label].apis.map((api) => api.id)))];
  const cell = (label, id, field) => {
    const api = runs[label].apis.find((item) => item.id === id);
    if (!api) return "not run";
    if (api.error) return "parse failed";
    return field(api);
  };
  const lines = [];
  const section = (title, note, field) => {
    lines.push(`### ${title}`, "", note, "", `| API | SDK compared | joined | ${order.join(" | ")} |`, `| --- | --- | ---: | ${order.map(() => "---:").join(" | ")} |`);
    for (const id of ids) {
      const ref = runs[order.at(-1)].apis.find((item) => item.id === id) ?? {};
      lines.push(`| ${id} | ${ref.sdk ?? ""} | ${ref.joined ?? ""} | ${order.map((label) => cell(label, id, field)).join(" | ")} |`);
    }
    const total = (label, key) => runs[label].apis.reduce((sum, api) => sum + (api[key] ?? 0), 0);
    lines.push(`| **all** | | ${total(order.at(-1), "joined")} | ${order.map((label) => field({ joined: total(label, "joined"), exact: total(label, "exact"), words: total(label, "words"), fallbacks: { length: runs[label].apis.reduce((sum, api) => sum + (api.fallbacks?.length ?? 0), 0) } })).join(" | ")} |`, "");
  };
  section("Exact agreement", "The generated TypeScript call path equals the SDK's, dot for dot: `inboxes.threads.emails.reply`.", (api) => `${api.exact}/${api.joined} (${pct(api.exact, api.joined)})`);
  section("Word agreement", "Same words in the same order once dots, case and separators are folded. This is the measure the earlier audits used.", (api) => `${api.words}/${api.joined} (${pct(api.words, api.joined)})`);
  section("Fallback names", "Emitted names that carry an underscore or are a bare HTTP verb, over every operation in the spec, joined or not.", (api) => String(api.fallbacks.length));
  for (const label of order.filter((item) => item !== "before")) {
    lines.push(`### Remaining disagreements, ${label}`, "", "| API | category | count | example (ours vs SDK) |", "| --- | --- | ---: | --- |");
    for (const api of runs[label].apis) {
      if (api.error) continue;
      for (const [category, count] of Object.entries(api.categories).sort((left, right) => right[1] - left[1])) {
        const example = api.disagreements.find((pair) => pair.category === category);
        lines.push(`| ${api.id} | ${category} | ${count} | \`${example.ours}\` vs \`${example.sdk[0]}\` |`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

if (args.includes("--table")) process.stdout.write(`${table()}\n`);
else await run();
