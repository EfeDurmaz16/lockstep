// lockstep org: an org name, a domain, a package or a docs URL in; the facts report out (design-pr2.md 4.8).
// Exit 0 when the report is complete, 2 when it is not (rate limit, budget, network, offline miss), with the
// partial report still written and the reason on stderr. Never 1: a facts report has no pass or fail.
// --depth judged (design PR 10 section 3.11) clones and reads each surface and adds the judged report on top of the
// facts: exit 0 when nothing shown is at high or above, 1 when something is, 2 when the run is partial or nothing
// could be judged.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { RuntimeContext } from "../runtime/index.js";
import type { CommandContext, FlagSpec } from "./registry.js";

export const ORG_FLAGS: readonly FlagSpec[] = [
  { name: "--also", kind: "value", summary: "another GitHub login of the same company (repeatable)" },
  { name: "--depth", kind: "value", summary: "facts (default, no full clone), artifacts (with --probe: clones SDKs to read the probe's routes) or judged (clones, reads and judges each surface)" },
  { name: "--out", kind: "value", summary: "write facts.json, facts.html and inventory.json to this folder; judged adds report.json, report.html and fix/<fingerprint>/" },
  { name: "--json", kind: "boolean", summary: "print the lockstep.org-facts/v1 JSON on stdout (judged: the lockstep.org-report/v2 JSON)" },
  { name: "--probe", kind: "boolean", summary: "send the GET-only deprecation probe (25 requests, one a second, no credentials)" },
  { name: "--api-base-url", kind: "value", summary: "base URL for the probe when no spec or README names one" },
  { name: "--docs", kind: "value", summary: "a docs URL or folder whose documented GET routes the probe may send" },
  { name: "--probe-contact", kind: "value", summary: "a contact address added to the probe's user agent" },
  { name: "--max-repos", kind: "value", summary: "how many candidate repositories to read (default 80)" },
  { name: "--github-token-env", kind: "value", summary: "env name of a GitHub token; default the first of LOCKSTEP_GITHUB_TOKEN, GITHUB_TOKEN, GH_TOKEN" },
  { name: "--offline", kind: "boolean", summary: "read only from the fact store" },
  { name: "--store", kind: "value", summary: "a fact store folder, or a snapshot file (.json.gz, implies --offline)" },
  { name: "--record", kind: "value", summary: "write this run's fact store snapshot (.json.gz)" },
  // --depth judged only (design PR 10 section 3.11).
  { name: "--spec", kind: "value", summary: "judged: a reference spec file (repeatable); default a spec found in the org" },
  { name: "--sandbox-base-url", kind: "value", summary: "judged: run the evidence engine read-only against this sandbox or staging URL" },
  { name: "--sandbox-token-env", kind: "value", summary: "judged: env name of the sandbox credential (never a value on the command line)" },
  { name: "--prove", kind: "boolean", summary: "judged: run each generated test against the published SDK, in a container with no network" },
  { name: "--prove-on", kind: "value", summary: "judged: host runs the proofs on this machine instead of the container" },
  { name: "--baseline", kind: "value", summary: "judged: a lockstep-baseline.json whose entries are hidden" },
  { name: "--corrections", kind: "value", summary: "judged: the correction log to print (lockstep.corrections/v1)" },
  { name: "--min-severity", kind: "value", summary: "judged: high, medium or low (default low); shown findings under it are hidden" },
  { name: "--show-score", kind: "boolean", summary: "judged: print the score in the HTML and text (it is always in the JSON)" },
  { name: "--emit-labels", kind: "value", summary: "judged: write the owner annotation label rows to this file" },
];

/** Flags only --depth judged reads: given with another depth they are refused, before any request. */
const JUDGED_ONLY = ["--spec", "--sandbox-base-url", "--sandbox-token-env", "--prove", "--prove-on", "--baseline", "--corrections", "--min-severity", "--show-score", "--emit-labels"] as const;

const USAGE = "usage: lockstep org <name | domain | npm:pkg | pypi:pkg | maven:group:artifact | https://docs-url> [--json] [--out dir] [--probe] [--also login]";

export interface OrgIo {
  out(text: string): void;
  err(text: string): void;
}

/** Test seams for the library entry. Never reachable from argv or the environment. */
export interface OrgSeams {
  siteUrl?: (domain: string) => string;
  /** Overrides the probe's wait between requests. */
  sleep?: (ms: number) => Promise<void>;
  /** Overrides the probe's minimum interval. */
  probeIntervalMs?: number;
  /** Overrides the discovery budget (raw reads, REST calls, wall clock), for tests of how a run ends. */
  budget?: Partial<import("../org/discover.js").DiscoveryBudget>;
  /** Candidates read at the same time. */
  concurrency?: number;
}

interface OrgFlags {
  input?: string;
  also: string[];
  depth: "facts" | "artifacts" | "judged";
  out?: string;
  json: boolean;
  probe: boolean;
  apiBaseUrl?: string;
  docs?: string;
  probeContact?: string;
  maxRepos?: number;
  githubTokenEnv?: string;
  offline: boolean;
  store?: string;
  record?: string;
  /** --depth judged only. */
  spec: string[];
  sandboxBaseUrl?: string;
  sandboxTokenEnv?: string;
  prove: boolean;
  proveOn?: string;
  baseline?: string;
  corrections?: string;
  minSeverity?: string;
  showScore: boolean;
  emitLabels?: string;
  /** The judged-only flags that were given, for the check that refuses them at another depth. */
  judgedFlags: string[];
}

export class UsageError extends Error {}

/**
 * The flags as ORG_FLAGS lists them: the help page and the parser read one list, so a flag cannot be listed and
 * refused, or accepted and unlisted. Only the values are checked here (--depth, --max-repos); the cross-checks
 * between flags (--depth artifacts needs --probe, --store with --record) are in runOrg.
 */
export function parseOrgFlags(argv: readonly string[]): OrgFlags {
  const values = new Map<string, string[]>();
  const booleans = new Set<string>();
  let input: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    if (!item.startsWith("-")) {
      if (input !== undefined) throw new UsageError(`lockstep org takes one input; got ${input} and ${item}`);
      input = item;
      continue;
    }
    const spec = ORG_FLAGS.find((row) => row.name === item);
    if (!spec) throw new UsageError(`unknown flag ${item} for lockstep org`);
    if (spec.kind === "boolean") {
      booleans.add(item);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${item} needs a value`);
    values.set(item, [...(values.get(item) ?? []), next]);
    i += 1;
  }
  const last = (name: string): string | undefined => values.get(name)?.at(-1);
  const depth = last("--depth") ?? "facts";
  if (depth !== "facts" && depth !== "artifacts" && depth !== "judged") throw new UsageError("--depth is facts, artifacts or judged");
  const maxRepos = last("--max-repos");
  const count = maxRepos === undefined ? undefined : Number(maxRepos);
  if (count !== undefined && (!Number.isInteger(count) || count <= 0)) throw new UsageError("--max-repos must be a positive integer");
  const pick = (
    name: string,
    key: "out" | "apiBaseUrl" | "docs" | "probeContact" | "githubTokenEnv" | "store" | "record" | "sandboxBaseUrl" | "sandboxTokenEnv" | "proveOn" | "baseline" | "corrections" | "minSeverity" | "emitLabels",
  ): Partial<OrgFlags> => {
    const value = last(name);
    return value === undefined ? {} : { [key]: value };
  };
  return {
    ...(input !== undefined ? { input } : {}),
    also: values.get("--also") ?? [],
    depth,
    json: booleans.has("--json"),
    probe: booleans.has("--probe"),
    offline: booleans.has("--offline"),
    ...(count !== undefined ? { maxRepos: count } : {}),
    ...pick("--out", "out"),
    ...pick("--api-base-url", "apiBaseUrl"),
    ...pick("--docs", "docs"),
    ...pick("--probe-contact", "probeContact"),
    ...pick("--github-token-env", "githubTokenEnv"),
    ...pick("--store", "store"),
    ...pick("--record", "record"),
    spec: values.get("--spec") ?? [],
    prove: booleans.has("--prove"),
    showScore: booleans.has("--show-score"),
    ...pick("--sandbox-base-url", "sandboxBaseUrl"),
    ...pick("--sandbox-token-env", "sandboxTokenEnv"),
    ...pick("--prove-on", "proveOn"),
    ...pick("--baseline", "baseline"),
    ...pick("--corrections", "corrections"),
    ...pick("--min-severity", "minSeverity"),
    ...pick("--emit-labels", "emitLabels"),
    judgedFlags: JUDGED_ONLY.filter((name) => values.has(name) || booleans.has(name)),
  };
}

function snapshotTime(snapshot: unknown): Date | undefined {
  const entries = (snapshot as { entries?: Array<{ storedAt?: unknown }> } | undefined)?.entries ?? [];
  const latest = entries.map((entry) => (typeof entry.storedAt === "string" ? entry.storedAt : "")).filter(Boolean).sort().pop();
  return latest ? new Date(latest) : undefined;
}

/** The library entry: runs one org and writes through `io`. Returns the exit code. */
export async function runOrg(argv: readonly string[], runtime: RuntimeContext, io: OrgIo, seams: OrgSeams = {}): Promise<number> {
  let flags: OrgFlags;
  try {
    flags = parseOrgFlags(argv);
    if (!flags.input) throw new UsageError("lockstep org needs an input");
    // artifacts clones SDKs only to read the GET routes the probe may send; without --probe it would read nothing more.
    if (flags.depth === "artifacts" && !flags.probe) throw new UsageError("--depth artifacts clones SDKs only to read GET routes for the probe; it does nothing without --probe");
    if (flags.depth !== "judged" && flags.judgedFlags.length) throw new UsageError(`${flags.judgedFlags.join(", ")} ${flags.judgedFlags.length > 1 ? "are" : "is"} read only with --depth judged`);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  // The judged options are checked before any request, so a wrong value costs nothing.
  let judged: { options: import("../org/judged/types.js").JudgedOptions; corrections: import("../org/report/method.js").Correction[] } | undefined;
  if (flags.depth === "judged") {
    const [{ judgedOptionsFrom, UsageError: FleetUsage }, { loadCorrections }] = await Promise.all([import("./fleet.js"), import("../org/report/method.js")]);
    try {
      const options = await judgedOptionsFrom(
        {
          spec: flags.spec,
          ...(flags.docs !== undefined ? { docs: flags.docs } : {}),
          prove: flags.prove,
          ...(flags.proveOn !== undefined ? { proveOn: flags.proveOn } : {}),
          ...(flags.baseline !== undefined ? { baseline: flags.baseline } : {}),
          ...(flags.minSeverity !== undefined ? { minSeverity: flags.minSeverity } : {}),
          ...(flags.sandboxBaseUrl !== undefined ? { sandboxBaseUrl: flags.sandboxBaseUrl } : {}),
          ...(flags.sandboxTokenEnv !== undefined ? { sandboxTokenEnv: flags.sandboxTokenEnv } : {}),
        },
        runtime,
      );
      judged = { options, corrections: loadCorrections(flags.corrections === undefined ? undefined : resolve(runtime.cwd, flags.corrections)) };
    } catch (error) {
      if (!(error instanceof FleetUsage) && !(error instanceof Error && flags.corrections !== undefined)) throw error;
      io.err(`${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`);
      return 2;
    }
  }
  const [{ parseOrgInput }, { buildInventory }, { deriveFacts }, { buildFactsReport, toJson }, { renderFactsHtml }, { renderFactsText }, store, probe, { githubCredentialName }, { networkLine }] = await Promise.all([
    import("../org/input.js"),
    import("../org/inventory.js"),
    import("../org/facts.js"),
    import("../org/report/facts.js"),
    import("../org/report/html.js"),
    import("../org/report/text.js"),
    import("../org/store.js"),
    import("../org/probe.js"),
    import("../org/github.js"),
    import("../org/report/wording.js"),
  ]);

  let input: ReturnType<typeof parseOrgInput>;
  try {
    input = parseOrgInput(flags.input!);
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (flags.probeContact !== undefined && !probe.isProbeContact(flags.probeContact)) {
    io.err("--probe-contact takes an email address or a URL with no spaces, at most 120 characters\n");
    return 2;
  }

  // The fact store: a snapshot file (offline, in memory), a folder, or <cache>/facts.
  let facts: import("../org/store.js").FactStore;
  let now = runtime.now();
  let replay = false;
  if (flags.store && /\.json(\.gz)?$/i.test(flags.store)) {
    let snapshot: unknown;
    try {
      const bytes = readFileSync(resolve(runtime.cwd, flags.store));
      snapshot = JSON.parse((/\.gz$/i.test(flags.store) ? gunzipSync(bytes) : bytes).toString("utf8"));
    } catch (error) {
      io.err(`--store ${flags.store}: ${error instanceof Error ? error.message : String(error)}\n`);
      return 2;
    }
    // A replay is dated when the snapshot was recorded, so two replays give the same bytes.
    now = snapshotTime(snapshot) ?? now;
    replay = true;
    const at = now;
    try {
      facts = store.factStoreFromSnapshot(snapshot, () => at);
    } catch (error) {
      io.err(`--store ${flags.store}: ${error instanceof Error ? error.message : String(error)}\n`);
      return 2;
    }
  } else {
    facts = store.openFactStore({ dir: flags.store ? resolve(runtime.cwd, flags.store) : join(runtime.workspace.root, "facts"), offline: flags.offline, now: () => runtime.now() });
  }
  const replayAt = now;
  const runtimeAt: RuntimeContext = replay ? { ...runtime, now: () => replayAt } : runtime;

  const credential = flags.githubTokenEnv ?? githubCredentialName(runtime);
  if (flags.githubTokenEnv && !runtime.creds.get(flags.githubTokenEnv)) {
    io.err(`--github-token-env ${flags.githubTokenEnv}: no token by that name reached Lockstep (it is unset, or not allowed; pass --pass-env ${flags.githubTokenEnv})\n`);
    return 2;
  }
  if (runtime.env.get("HTTPS_PROXY") || runtime.env.get("https_proxy")) io.err("lockstep org: HTTPS_PROXY is set, and lockstep org does not use a proxy; requests go direct.\n");
  if (!credential && !facts.offline) io.err("lockstep org: no GitHub token, so GitHub allows about 60 REST calls an hour; one org takes about 15 to 45. Set GITHUB_TOKEN (no scopes needed) for more.\n");

  let inventory: Awaited<ReturnType<typeof buildInventory>>;
  try {
    inventory = await buildInventory(input, runtimeAt, {
      // judged clones what it reads itself (src/org/judged/run.ts); the inventory stays at the facts depth.
      depth: flags.depth === "judged" ? "facts" : flags.depth,
      also: flags.also,
      store: facts,
      ...(credential ? { githubCredential: credential } : {}),
      ...(flags.maxRepos || seams.budget ? { budget: { ...seams.budget, ...(flags.maxRepos ? { maxCandidates: flags.maxRepos } : {}) } } : {}),
      ...(seams.concurrency ? { concurrency: seams.concurrency } : {}),
      ...(seams.siteUrl ? { siteUrl: seams.siteUrl } : {}),
      // The inventory reads what only the probe uses (the API origins READMEs name) when the probe runs.
      ...(flags.probe ? { probe: {} } : {}),
    });
  } catch (error) {
    if (error instanceof store.OfflineMiss) {
      io.err(`lockstep org: ${error.message}. The snapshot does not hold this run; record it again with --record.\n`);
      return 2;
    }
    io.err(`lockstep org: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }

  let probeResult: import("../org/types.js").ProbeResult | undefined;
  let probeNote: import("../org/facts.js").ProbeNote | undefined;
  if (!flags.probe) probeNote = { reason: "probe-off", detail: "the probe runs only with --probe" };
  else if (facts.offline) probeNote = { reason: "probe-off", detail: "an offline run sends no request" };
  else {
    const docsSource = flags.docs ?? (input.kind === "docs" ? input.url : undefined);
    let docsRoutes: import("../org/types.js").ProbeRoute[] = [];
    if (docsSource) {
      try {
        docsRoutes = (await probe.docsProbeRoutes(/^https?:\/\//i.test(docsSource) ? docsSource : resolve(runtime.cwd, docsSource), runtime)).routes;
      } catch (error) {
        io.err(`lockstep org: --docs ${docsSource} gave no routes: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    // The SDK clones count in the run's limits, so an artifacts run states every clone it made.
    const sdkRead = flags.depth === "artifacts" ? await probe.sdkReadProbeRoutes(inventory, runtime, { meter: inventory.limits }).catch((error: unknown) => {
      io.err(`lockstep org: reading SDK routes for the probe stopped: ${error instanceof Error ? error.message : String(error)}\n`);
      return [];
    }) : [];
    const routes = probe.probeCandidates(inventory, { docs: docsRoutes, sdkRead });
    const base = probe.inferBaseUrl(inventory, flags.apiBaseUrl);
    if (!base) probeNote = { reason: "no-base-url", detail: "no spec server and no https://api.<domain> origin in two READMEs" };
    else {
      try {
        probeResult = await probe.probeRoutes(routes, base.url, runtime, seams.probeIntervalMs !== undefined ? { minIntervalMs: seams.probeIntervalMs } : {}, {
          baseUrlFrom: base.from,
          ...(flags.probeContact ? { contact: flags.probeContact } : {}),
          ...(seams.sleep ? { sleep: seams.sleep } : {}),
        });
      } catch (error) {
        io.err(`lockstep org: the probe did not run: ${error instanceof Error ? error.message : String(error)}\n`);
        probeNote = { reason: "no-base-url", detail: `${base.url} is not a URL the probe can send to` };
      }
    }
  }

  const derived = deriveFacts(inventory, { ...(probeResult ? { probe: probeResult } : {}), ...(probeNote ? { probeNote } : {}) });
  const report = buildFactsReport(inventory, derived, { ...(probeResult ? { probe: probeResult } : {}), version: runtime.version, now, command: `lockstep org ${argv.join(" ")}` });
  if (judged) return runJudged({ flags, runtime: runtimeAt, io, inventory, derived, factsReport: report, facts, judged: { ...judged, options: { ...judged.options, ...(probeResult ? { probe: probeResult } : {}) } } });
  const json = toJson(report);

  if (flags.out) {
    const dir = resolve(runtime.cwd, flags.out);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "facts.json"), json);
    writeFileSync(join(dir, "facts.html"), renderFactsHtml(report));
    writeFileSync(join(dir, "inventory.json"), toJson(inventory));
    io.err(`wrote ${join(dir, "facts.json")}, facts.html and inventory.json\n`);
  }
  if (flags.record) {
    const path = resolve(runtime.cwd, flags.record);
    writeFileSync(path, gzipSync(Buffer.from(toJson(facts.snapshot()))));
    io.err(`wrote ${path}\n`);
  }
  io.out(flags.json ? json : renderFactsText(report));
  if (!inventory.limits.complete) {
    const { stoppedBy, networkErrors, restResetAt } = inventory.limits;
    const why = stoppedBy || !networkErrors ? `the run stopped (${stoppedBy ?? "incomplete"})` : `${networkLine(networkErrors)}, and a second run may read ${networkErrors === 1 ? "it" : "them"}`;
    io.err(`lockstep org: the report is partial: ${why}${restResetAt ? `; GitHub's limit resets at ${restResetAt}` : ""}.\n`);
    return 2;
  }
  return 0;
}

/** The judged tier on top of the facts (design PR 10 section 3.11): the judged report, its files, and the exit code. */
async function runJudged(input: {
  flags: OrgFlags;
  runtime: RuntimeContext;
  io: OrgIo;
  inventory: import("../org/types.js").OrgInventory;
  derived: { facts: import("../org/facts.js").OrgFact[]; notCompared: import("../org/facts.js").NotCompared[] };
  factsReport: import("../org/report/facts.js").OrgFactsReport;
  facts: import("../org/store.js").FactStore;
  judged: { options: import("../org/judged/types.js").JudgedOptions; corrections: import("../org/report/method.js").Correction[] };
}): Promise<number> {
  const { flags, runtime, io, inventory } = input;
  const [{ buildJudgedReport }, { toJudgedJson }, { renderJudgedText }, { judgedExit }, { writeJudgedFiles, generatedTargets }, { writePlanFolders }, { toJson, renderFactsHtml }, { annotationLabels }, { HOST_PROOF_WARNING }] = await Promise.all([
    import("../org/judged/run.js"),
    import("../org/report/model.js"),
    import("../org/report/page.js"),
    import("../org/report/fleet-view.js"),
    import("./fleet.js"),
    import("./fix.js"),
    import("../org/report/facts.js").then(async (facts) => ({ toJson: facts.toJson, renderFactsHtml: (await import("../org/report/html.js")).renderFactsHtml })),
    import("../org/judged/annotations.js"),
    import("../org/fix/prove.js"),
  ]);
  if (input.judged.options.proveWhere === "host") io.err(`${HOST_PROOF_WARNING}\n`);
  let report: import("../org/report/model.js").JudgedReport;
  try {
    report = await buildJudgedReport({ inventory, facts: input.derived, factsReport: input.factsReport, options: input.judged.options, corrections: input.judged.corrections }, runtime, { generatedTarget: await generatedTargets(runtime, io) });
  } catch (error) {
    io.err(`lockstep org: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (flags.out) {
    const dir = resolve(runtime.cwd, flags.out);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "facts.json"), toJson(input.factsReport));
    writeFileSync(join(dir, "facts.html"), renderFactsHtml(input.factsReport));
    writeFileSync(join(dir, "inventory.json"), toJson(inventory));
    await writeJudgedFiles(dir, report, { showScore: flags.showScore });
    const plans = report.findings.filter((row) => row.disposition === "shown" && row.fix).map((row) => ({ fingerprint: row.finding.fingerprint, plan: row.fix! }));
    writePlanFolders(dir, plans);
    io.err(`wrote ${join(dir, "report.json")}, report.html, facts.json, facts.html, inventory.json and ${plans.length} fix folder(s)\n`);
  }
  if (flags.record) {
    const path = resolve(runtime.cwd, flags.record);
    writeFileSync(path, gzipSync(Buffer.from(toJson(input.facts.snapshot()))));
    io.err(`wrote ${path}\n`);
  }
  if (flags.emitLabels) {
    const path = resolve(runtime.cwd, flags.emitLabels);
    writeFileSync(path, toJson(annotationLabels(report)));
    io.err(`wrote ${path}\n`);
  }
  io.out(flags.json ? toJudgedJson(report) : renderJudgedText(report, { ...(flags.showScore ? { showScore: true } : {}) }));
  if (!inventory.limits.complete) {
    io.err(`lockstep org: the report is partial: the inventory stopped (${inventory.limits.stoppedBy ?? "incomplete"}).\n`);
    return 2;
  }
  return judgedExit(report);
}

export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  return runOrg(argv, runtime, { out: (text) => void stdout.write(text), err: (text) => void stderr.write(text) });
}
