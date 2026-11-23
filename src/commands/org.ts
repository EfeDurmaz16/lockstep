// lockstep org: an org name, a domain, a package or a docs URL in; the facts report out (design-pr2.md 4.8).
// Exit 0 when the report is complete, 2 when it is not (rate limit, budget, network, offline miss), with the
// partial report still written and the reason on stderr. Never 1: a facts report has no pass or fail.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { RuntimeContext } from "../runtime/index.js";
import type { CommandContext, FlagSpec } from "./registry.js";

export const ORG_FLAGS: readonly FlagSpec[] = [
  { name: "--also", kind: "value", summary: "another GitHub login of the same company (repeatable)" },
  { name: "--depth", kind: "value", summary: "facts (default, no full clone) or artifacts (with --probe: clones SDKs to read the probe's routes)" },
  { name: "--out", kind: "value", summary: "write facts.json, facts.html and inventory.json to this folder" },
  { name: "--json", kind: "boolean", summary: "print the lockstep.org-facts/v1 JSON on stdout" },
  { name: "--probe", kind: "boolean", summary: "send the GET-only deprecation probe (25 requests, one a second, no credentials)" },
  { name: "--api-base-url", kind: "value", summary: "base URL for the probe when no spec or README names one" },
  { name: "--docs", kind: "value", summary: "a docs URL or folder whose documented GET routes the probe may send" },
  { name: "--probe-contact", kind: "value", summary: "a contact address added to the probe's user agent" },
  { name: "--max-repos", kind: "value", summary: "how many candidate repositories to read (default 80)" },
  { name: "--github-token-env", kind: "value", summary: "env name of a GitHub token; default the first of LOCKSTEP_GITHUB_TOKEN, GITHUB_TOKEN, GH_TOKEN" },
  { name: "--offline", kind: "boolean", summary: "read only from the fact store" },
  { name: "--store", kind: "value", summary: "a fact store folder, or a snapshot file (.json.gz, implies --offline)" },
  { name: "--record", kind: "value", summary: "write this run's fact store snapshot (.json.gz)" },
];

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
  depth: "facts" | "artifacts";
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
}

class UsageError extends Error {}

function parseFlags(argv: readonly string[]): OrgFlags {
  const flags: OrgFlags = { also: [], depth: "facts", json: false, probe: false, offline: false };
  const flagArg = (i: number, name: string): string => {
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${name} needs a value`);
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    switch (item) {
      case "--json":
        flags.json = true;
        break;
      case "--probe":
        flags.probe = true;
        break;
      case "--offline":
        flags.offline = true;
        break;
      case "--also":
        flags.also.push(flagArg(i, item));
        i += 1;
        break;
      case "--depth": {
        const depth = flagArg(i, item);
        if (depth !== "facts" && depth !== "artifacts") throw new UsageError("--depth is facts or artifacts");
        flags.depth = depth;
        i += 1;
        break;
      }
      case "--max-repos": {
        const count = Number(flagArg(i, item));
        if (!Number.isInteger(count) || count <= 0) throw new UsageError("--max-repos must be a positive integer");
        flags.maxRepos = count;
        i += 1;
        break;
      }
      case "--out":
      case "--api-base-url":
      case "--docs":
      case "--probe-contact":
      case "--github-token-env":
      case "--store":
      case "--record": {
        const text = flagArg(i, item);
        const key = { "--out": "out", "--api-base-url": "apiBaseUrl", "--docs": "docs", "--probe-contact": "probeContact", "--github-token-env": "githubTokenEnv", "--store": "store", "--record": "record" }[item] as "out" | "apiBaseUrl" | "docs" | "probeContact" | "githubTokenEnv" | "store" | "record";
        flags[key] = text;
        i += 1;
        break;
      }
      default:
        if (item.startsWith("-")) throw new UsageError(`unknown flag ${item} for lockstep org`);
        if (flags.input !== undefined) throw new UsageError(`lockstep org takes one input; got ${flags.input} and ${item}`);
        flags.input = item;
    }
  }
  return flags;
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
    flags = parseFlags(argv);
    if (!flags.input) throw new UsageError("lockstep org needs an input");
    // artifacts clones SDKs only to read the GET routes the probe may send; without --probe it would read nothing more.
    if (flags.depth === "artifacts" && !flags.probe) throw new UsageError("--depth artifacts clones SDKs only to read GET routes for the probe; it does nothing without --probe");
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n${USAGE}\n`);
    return 2;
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
      depth: flags.depth,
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

export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  return runOrg(argv, runtime, { out: (text) => void stdout.write(text), err: (text) => void stderr.write(text) });
}
