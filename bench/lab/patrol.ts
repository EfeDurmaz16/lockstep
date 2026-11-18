import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { polarToken } from "./polar-token.js";
import { packageRoot } from "../../src/project.js";
import { redactValue, secretsFrom } from "../../src/redact.js";

export interface PatrolGet {
  id: string;
  path: string;
}

export interface PatrolTarget {
  id: string;
  baseUrl: string;
  headers?: Record<string, string>;
  auth?: "polar" | "none";
  gets: PatrolGet[];
}

export interface PatrolProbe {
  target: string;
  id: string;
  url: string;
  status: number;
  ok: boolean;
  keys: string[];
  error?: string;
}

export interface PatrolFinding {
  id: string;
  target: string;
  probe: string;
  kind: "http-error" | "field-removed" | "status-change";
  detail: string;
}

export interface PatrolRun {
  date: string;
  userAgent: string;
  probes: PatrolProbe[];
  findings: PatrolFinding[];
}

export interface PatrolDiff {
  before: string;
  after: string;
  new: PatrolFinding[];
  gone: PatrolFinding[];
  same: PatrolFinding[];
}

export const PATROL_TARGETS: PatrolTarget[] = [
  { id: "jikan", baseUrl: "https://api.jikan.moe", gets: [{ id: "anime-1", path: "/v4/anime/1" }] },
  {
    id: "pokeapi",
    baseUrl: "https://pokeapi.co",
    gets: [
      { id: "pokemon-1", path: "/api/v2/pokemon/1/" },
      { id: "pokemon-list", path: "/api/v2/pokemon/?limit=1" },
    ],
  },
  {
    id: "off",
    baseUrl: "https://world.openfoodfacts.org",
    gets: [{ id: "product", path: "/api/v2/product/3017620422003" }],
  },
  {
    id: "whop",
    baseUrl: "https://api.whop.com/api/v1",
    headers: { "Api-Version-Date": "2026-07-20" },
    gets: [{ id: "user-j", path: "/users/j" }],
  },
  {
    id: "polar",
    baseUrl: "https://sandbox-api.polar.sh",
    auth: "polar",
    gets: [{ id: "organizations", path: "/v1/organizations/?limit=1" }],
  },
];

const UA = "lockstep/0.1";

export function patrolDir(root = packageRoot()): string {
  return resolve(root, "experiments/patrol");
}

export function todayStamp(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function jsonKeys(value: unknown): string[] {
  if (Array.isArray(value)) return ["[]"];
  if (value && typeof value === "object") return Object.keys(value).sort();
  return [];
}

function probeKey(probe: PatrolProbe): string {
  return `${probe.target}/${probe.id}`;
}

function findingKey(finding: PatrolFinding): string {
  return finding.id;
}

async function getOnce(target: PatrolTarget, item: PatrolGet, token?: string): Promise<PatrolProbe> {
  const root = target.baseUrl.replace(/\/$/, "");
  const suffix = item.path.startsWith("/") ? item.path : `/${item.path}`;
  const url = `${root}${suffix}`;
  const headers: Record<string, string> = { "user-agent": UA, ...target.headers };
  if (target.auth === "polar" && token) headers.authorization = `Bearer ${token}`;
  try {
    const response = await fetch(url, { method: "GET", headers });
    let keys: string[] = [];
    const text = await response.text();
    try {
      keys = jsonKeys(JSON.parse(text) as unknown);
    } catch {
      keys = [];
    }
    return {
      target: target.id,
      id: item.id,
      url,
      status: response.status,
      ok: response.ok,
      keys,
      error: response.ok ? undefined : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      target: target.id,
      id: item.id,
      url,
      status: 0,
      ok: false,
      keys: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function findingsFromProbes(probes: PatrolProbe[], previous?: PatrolRun): PatrolFinding[] {
  const prev = new Map((previous?.probes ?? []).map((probe) => [probeKey(probe), probe]));
  const out: PatrolFinding[] = [];
  for (const probe of probes) {
    if (!probe.ok) {
      out.push({
        id: `${probeKey(probe)}/http-error`,
        target: probe.target,
        probe: probe.id,
        kind: "http-error",
        detail: probe.error ?? `HTTP ${probe.status}`,
      });
    }
    const before = prev.get(probeKey(probe));
    if (!before) continue;
    if (before.status !== probe.status) {
      out.push({
        id: `${probeKey(probe)}/status-change`,
        target: probe.target,
        probe: probe.id,
        kind: "status-change",
        detail: `${before.status} → ${probe.status}`,
      });
    }
    const lost = before.keys.filter((key) => !probe.keys.includes(key));
    for (const key of lost) {
      out.push({
        id: `${probeKey(probe)}/field-removed/${key}`,
        target: probe.target,
        probe: probe.id,
        kind: "field-removed",
        detail: key,
      });
    }
  }
  return out;
}

export function diffPatrol(before: PatrolRun, after: PatrolRun): PatrolDiff {
  const oldIds = new Map(before.findings.map((finding) => [findingKey(finding), finding]));
  const newIds = new Map(after.findings.map((finding) => [findingKey(finding), finding]));
  const next: PatrolFinding[] = [];
  const gone: PatrolFinding[] = [];
  const same: PatrolFinding[] = [];
  for (const finding of after.findings) {
    if (oldIds.has(findingKey(finding))) same.push(finding);
    else next.push(finding);
  }
  for (const finding of before.findings) {
    if (!newIds.has(findingKey(finding))) gone.push(finding);
  }
  return { before: before.date, after: after.date, new: next, gone, same };
}

export function formatPatrolDiff(diff: PatrolDiff): string {
  const lines = [
    `patrol ${diff.after} vs ${diff.before}`,
    `new: ${diff.new.length}`,
    `gone: ${diff.gone.length}`,
    `same: ${diff.same.length}`,
  ];
  if (diff.new.length) {
    lines.push("", "new");
    for (const finding of diff.new) lines.push(`  ${finding.id} ${finding.detail}`);
  }
  if (diff.gone.length) {
    lines.push("", "gone");
    for (const finding of diff.gone) lines.push(`  ${finding.id} ${finding.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

export function listPatrolDates(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name) && existsSync(join(dir, name, "run.json")))
    .sort();
}

export function loadPatrolRun(dir: string, date: string): PatrolRun {
  return JSON.parse(readFileSync(join(dir, date, "run.json"), "utf8")) as PatrolRun;
}

export function writePatrolRun(dir: string, run: PatrolRun, secrets: string[] = []): string {
  const folder = join(dir, run.date);
  mkdirSync(folder, { recursive: true });
  const safe = redactValue(run, secrets) as PatrolRun;
  writeFileSync(join(folder, "run.json"), `${JSON.stringify(safe, null, 2)}\n`);
  return folder;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export async function runPatrol(opts: {
  out?: string;
  date?: string;
  targets?: PatrolTarget[];
  token?: string;
  pauseMs?: number;
}): Promise<{ run: PatrolRun; diff?: PatrolDiff; dir: string }> {
  const dir = resolve(opts.out ?? patrolDir());
  const date = opts.date ?? todayStamp();
  const targets = opts.targets ?? PATROL_TARGETS;
  const token = opts.token ?? polarToken();
  const probes: PatrolProbe[] = [];
  for (const target of targets) {
    for (const item of target.gets) {
      probes.push(await getOnce(target, item, token));
      if ((opts.pauseMs ?? 200) > 0) await sleep(opts.pauseMs ?? 200);
    }
  }
  const dates = listPatrolDates(dir).filter((item) => item < date);
  const previous = dates.length ? loadPatrolRun(dir, dates[dates.length - 1] ?? "") : undefined;
  const run: PatrolRun = {
    date,
    userAgent: UA,
    probes,
    findings: findingsFromProbes(probes, previous),
  };
  const secrets = secretsFrom(token);
  const folder = writePatrolRun(dir, run, secrets);
  let diff: PatrolDiff | undefined;
  if (previous) {
    diff = diffPatrol(previous, run);
    writeFileSync(join(folder, "diff.md"), formatPatrolDiff(diff));
    writeFileSync(join(folder, "diff.json"), `${JSON.stringify(redactValue(diff, secrets), null, 2)}\n`);
  }
  return { run, diff, dir };
}

export function formatPatrol(run: PatrolRun, diff?: PatrolDiff): string {
  const lines = [`patrol ${run.date}: ${run.probes.length} GETs, ${run.findings.length} findings`];
  for (const probe of run.probes) {
    lines.push(`  ${probe.target}/${probe.id} ${probe.status} ${probe.ok ? "ok" : probe.error ?? "fail"}`);
  }
  if (diff) lines.push(formatPatrolDiff(diff).trimEnd());
  return `${lines.join("\n")}\n`;
}
