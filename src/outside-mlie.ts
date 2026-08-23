import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCachedFetcher, GITHUB_MLIE_CEILING, OUTSIDE_USER_AGENT } from "./cached-fetch.js";
import type { Operation } from "./ir.js";
import { parseOpenApi } from "./parse.js";
import { packageRoot } from "./project.js";
import { specWireFindings, type SpecWireFinding } from "./spec-wire.js";

interface SliceRow {
  operationId: string;
  path: string;
  fill: Record<string, string>;
  query?: Record<string, string>;
}

export const GITHUB_MLIE_SLICE: SliceRow[] = [
  { operationId: "emojis/get", path: "/emojis", fill: {} },
  { operationId: "meta/get", path: "/meta", fill: {} },
  { operationId: "rate-limit/get", path: "/rate_limit", fill: {} },
  { operationId: "gitignore/get-all-templates", path: "/gitignore/templates", fill: {} },
  { operationId: "gitignore/get-template", path: "/gitignore/templates/{name}", fill: { name: "Node" } },
  { operationId: "licenses/get-all-commonly-used", path: "/licenses", fill: {} },
  { operationId: "licenses/get", path: "/licenses/{license}", fill: { license: "mit" } },
  { operationId: "users/get-by-username", path: "/users/{username}", fill: { username: "octocat" } },
  { operationId: "users/get-by-username", path: "/users/{username}", fill: { username: "defunkt" } },
  { operationId: "repos/list-for-user", path: "/users/{username}/repos", fill: { username: "octocat" }, query: { per_page: "2" } },
  { operationId: "repos/get", path: "/repos/{owner}/{repo}", fill: { owner: "octocat", repo: "Hello-World" } },
  { operationId: "repos/list-languages", path: "/repos/{owner}/{repo}/languages", fill: { owner: "octocat", repo: "Hello-World" } },
  { operationId: "repos/list-commits", path: "/repos/{owner}/{repo}/commits", fill: { owner: "octocat", repo: "Hello-World" }, query: { per_page: "2" } },
  { operationId: "repos/list-contributors", path: "/repos/{owner}/{repo}/contributors", fill: { owner: "octocat", repo: "Hello-World" }, query: { per_page: "2" } },
  { operationId: "orgs/get", path: "/orgs/{org}", fill: { org: "github" } },
  { operationId: "orgs/list", path: "/organizations", fill: {}, query: { per_page: "2" } },
];

function interpolate(path: string, fill: Record<string, string>): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(fill[name] ?? ""));
}

function findOp(ops: Operation[], row: SliceRow): Operation {
  const hit = ops.find((op) => op.method === "get" && op.path === row.path && op.id === row.operationId);
  if (!hit) throw new Error(`missing ${row.operationId} ${row.path}`);
  return hit;
}

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function mainFinding(findings: SpecWireFinding[]): SpecWireFinding[] {
  return findings.filter((row) => row.kind !== "extra_field");
}

export async function runGithubMlie(): Promise<{ networkRequests: number; rows: unknown[]; candidates: number }> {
  if (GITHUB_MLIE_SLICE.length > GITHUB_MLIE_CEILING) throw new Error("slice larger than ceiling");
  const root = packageRoot();
  const specPath = resolve(root, "experiments/corpus/snapshots/github.json");
  const ir = parseOpenApi("github", readFileSync(specPath, "utf8"));
  const ops = ir.resources.flatMap((resource) => resource.operations);
  const cacheDir = resolve(root, "experiments/outside/cache/github");
  const fetcher = createCachedFetcher({ cacheDir, ceiling: GITHUB_MLIE_CEILING, userAgent: OUTSIDE_USER_AGENT });
  const rows = [];
  for (const slice of GITHUB_MLIE_SLICE) {
    const op = findOp(ops, slice);
    const path = interpolate(slice.path, slice.fill);
    const url = new URL(path, "https://api.github.com");
    for (const [key, value] of Object.entries(slice.query ?? {})) url.searchParams.set(key, value);
    const response = await fetcher.get(url.toString());
    const body = parseBody(response.bodyText);
    const declared = new Set([op.successStatus, ...op.errorStatuses].filter((n) => n > 0));
    declared.add(200);
    const statusUndeclared = !declared.has(response.status) && response.status !== 304;
    const wire = specWireFindings(op.success, body, ir.schemas);
    const serious = mainFinding(wire);
    rows.push({
      operationId: op.id,
      request: { method: "GET", url: url.toString(), fill: slice.fill, query: slice.query ?? {} },
      response: { status: response.status, cached: response.cached, contentType: response.headers["content-type"] ?? "" },
      spec: {
        path: op.path,
        successStatus: op.successStatus,
        errorStatuses: op.errorStatuses,
        successName: op.success.kind === "ref" ? op.success.name : op.success.kind,
      },
      statusUndeclared,
      findings: serious,
      extras: wire.filter((row) => row.kind === "extra_field").length,
      candidate: statusUndeclared || serious.length > 0,
    });
  }
  const candidates = rows.filter((row) => row.candidate);
  const outDir = resolve(root, "experiments/outside");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "mlie.json"),
    `${JSON.stringify({ networkRequests: fetcher.networkRequests(), rows, candidates: candidates.length }, null, 2)}\n`,
  );
  process.stdout.write(`MLIE candidates ${candidates.length} / ${rows.length}; network ${fetcher.networkRequests()}\n`);
  return { networkRequests: fetcher.networkRequests(), rows, candidates: candidates.length };
}
