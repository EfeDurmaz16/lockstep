// Real-site precision harness for docs-check. A site folder under test/fixtures/docs/precision/<site>/ holds
// recorded page snapshots, the vendor's spec, a manifest and hand labels. The pages are served from the
// wirekit recording server on loopback (a real socket, no mock), docs-check crawls them in process like it
// crawls the live site, and every finding is matched to a label by findingKey(). An unlabeled finding is an
// error, so new output forces a label.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../../src/commands/docs-check.js";
import type { CommandContext } from "../../src/commands/registry.js";
import type { DocsReport } from "../../src/docs/report.js";
import type { Finding } from "../../src/findings/types.js";
import { createRuntimeContext, type RuntimeContext } from "../../src/runtime/context.js";
import { NetRefused, type PolicyFetch } from "../../src/runtime/net.js";
import type { Respond } from "../../src/wirekit/script.js";
import { startRecordingServer, type RecordingServer } from "../../src/wirekit/server.js";

export const PRECISION_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "docs", "precision");

export interface PrecisionPage {
  /** The URL the page was recorded from; it is served at the same path (and query) on loopback. */
  url: string;
  /** File in pages/, relative to the site folder. */
  file: string;
  /** Content type to serve; defaults from the file extension. */
  contentType?: string;
  /** Response headers the live site sent that the engine reads (for example the platform header). */
  headers?: Record<string, string>;
}

export interface PrecisionSdk {
  /** The --sdk argument, with the path relative to the clone root: "ts:<path>". */
  arg: string;
  repo: string;
  sha: string;
  optional: true;
}

export interface PrecisionManifest {
  site: string;
  recordedAt: string;
  /** The live URLs docs-check was run on; the first is the crawl start. */
  sourceUrls: string[];
  /** The spec file (or files) in the folder, passed as --spec. */
  spec: string | string[];
  /** Extra docs-check arguments, for example ["--max-pages", "25"]. */
  args: string[];
  pages: PrecisionPage[];
  sdks?: PrecisionSdk[];
  /** The exit code docs-check must return on this folder, when the folder pins one (a correct page set exits 0). */
  expectExit?: number;
}

export type Verdict = "true" | "true-not-defect" | "false";

export interface PrecisionLabel {
  key: string;
  verdict: Verdict;
  why: string;
}

export interface PrecisionLabels {
  findings: PrecisionLabel[];
}

function anchorValue(finding: Finding, prefix: string): string {
  const hit = (finding.anchors ?? []).find((anchor) => anchor.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : "-";
}

function pagePath(file: string | undefined): string {
  if (!file) return "-";
  try {
    const url = new URL(file);
    return url.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return file;
  }
}

/**
 * The stable key of one finding: code, page path (origin dropped, so a page served on loopback keys like the
 * live page), operation, the heading anchor of the first evidence, and the found and expected anchors. No
 * line and no block id: both change when a page is trimmed or served from another origin.
 */
export function findingKey(finding: Finding): string {
  const first = finding.evidence[0];
  const anchor = first?.anchor && !first.anchor.startsWith("db_") ? first.anchor : "-";
  return [finding.code, pagePath(first?.file), finding.operationKey ?? "-", anchor, anchorValue(finding, "found:"), anchorValue(finding, "expected:")].join("|");
}

/** findingKey for each finding, in order; the n-th repeat of a key gets "#n" (from 2). */
export function findingKeys(findings: readonly Finding[]): string[] {
  const seen = new Map<string, number>();
  return findings.map((finding) => {
    const key = findingKey(finding);
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? key : `${key}#${count}`;
  });
}

/** Site folders: every folder under the root that holds a manifest.json. */
export function precisionSites(root: string = PRECISION_ROOT): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => statSync(join(root, name)).isDirectory() && existsSync(join(root, name, "manifest.json")))
    .sort();
}

export function readManifest(dir: string): PrecisionManifest {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as PrecisionManifest;
}

export function readLabels(dir: string): PrecisionLabels {
  const path = join(dir, "labels.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as PrecisionLabels) : { findings: [] };
}

/** The recorded text of a page file, the fixture header removed (an HTML comment, or leading "#" lines). */
export function pageText(path: string): string {
  const text = readFileSync(path, "utf8");
  if (text.startsWith("<!-- lockstep fixture")) return text.slice(text.indexOf("-->\n") + 4);
  if (text.startsWith("# lockstep fixture")) return text.replace(/^(#[^\n]*\n)+/, "");
  return text;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".yaml": "application/x-yaml; charset=utf-8",
};

function typeOf(file: string): string {
  const dot = file.lastIndexOf(".");
  return (dot >= 0 ? TYPES[file.slice(dot)] : undefined) ?? "text/plain; charset=utf-8";
}

/** The site's own origins (from sourceUrls and page URLs), longest first. Other origins (the API's) stay. */
function siteOrigins(manifest: PrecisionManifest): string[] {
  const origins = new Set<string>();
  for (const url of [...manifest.sourceUrls, ...manifest.pages.map((page) => page.url)]) origins.add(new URL(url).origin);
  return [...origins].sort((a, b) => b.length - a.length);
}

/** Serves the recorded pages of a site folder on loopback; in pages (not specs) the site's own origin is rewritten to the server. */
export async function serveRecordedSite(dir: string, manifest: PrecisionManifest = readManifest(dir)): Promise<RecordingServer> {
  const origins = siteOrigins(manifest);
  const table = new Map<string, { body: string; headers: Record<string, string> }>();
  let base = "";
  const rewrite = (text: string): string => origins.reduce((out, origin) => out.split(origin).join(base), text);
  const server = await startRecordingServer({
    responder: (request): Respond => {
      const entry = table.get(request.path);
      if (!entry) return { status: 404, headers: { "content-type": "text/html" }, body: { text: "<html><body>not found</body></html>" } };
      // Pages and indexes link to the site's own origin; a spec is served byte for byte, so its digest is the vendor's.
      const spec = /json|yaml/i.test(entry.headers["content-type"] ?? "");
      return { status: 200, headers: entry.headers, body: { text: spec ? entry.body : rewrite(entry.body) } };
    },
  });
  base = server.url;
  for (const page of manifest.pages) {
    const url = new URL(page.url);
    table.set(`${url.pathname}${url.search}`, { body: pageText(join(dir, page.file)), headers: { "content-type": page.contentType ?? typeOf(page.file), ...(page.headers ?? {}) } });
  }
  return server;
}

/** A runtime whose network refuses every host but loopback, with its cache in `scratch`. */
export function loopbackOnlyRuntime(scratch: string): RuntimeContext & { refused: string[] } {
  const base = createRuntimeContext({ cwd: scratch, processEnv: {}, cacheDir: join(scratch, "cache") });
  const refused: string[] = [];
  const http: PolicyFetch = (url, init) => {
    const host = new URL(url).hostname;
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
      refused.push(url);
      return Promise.reject(new NetRefused("host", url, `precision harness: ${host} is not loopback`));
    }
    return base.http(url, init);
  };
  return { ...base, http, refused };
}

export interface SiteRun {
  status: number;
  stderr: string;
  report: DocsReport;
  refused: string[];
}

/** Missing optional SDK clones, as "<repo>@<sha> at <path>" lines. */
export function missingSdks(manifest: PrecisionManifest, clonesRoot: string): string[] {
  return (manifest.sdks ?? []).filter((sdk) => !existsSync(join(clonesRoot, sdkPath(sdk)))).map((sdk) => `${sdk.repo}@${sdk.sha} at ${join(clonesRoot, sdkPath(sdk))}`);
}

function sdkPath(sdk: PrecisionSdk): string {
  const prefixed = /^([a-z]+):(.+)$/i.exec(sdk.arg);
  return prefixed ? prefixed[2]! : sdk.arg;
}

function sdkArg(sdk: PrecisionSdk, clonesRoot: string): string {
  const prefixed = /^([a-z]+):(.+)$/i.exec(sdk.arg);
  return prefixed ? `${prefixed[1]}:${join(clonesRoot, prefixed[2]!)}` : join(clonesRoot, sdk.arg);
}

/** Serves the folder, runs docs-check on it in process, and returns the JSON report. */
export async function runSite(dir: string, options: { clonesRoot?: string } = {}): Promise<SiteRun> {
  const manifest = readManifest(dir);
  const server = await serveRecordedSite(dir, manifest);
  const scratch = mkdtempSync(join(tmpdir(), "docs-precision-"));
  try {
    const start = new URL(manifest.sourceUrls[0]!);
    const specs = (Array.isArray(manifest.spec) ? manifest.spec : [manifest.spec]).flatMap((file) => ["--spec", join(dir, file)]);
    const sdks = (manifest.sdks ?? []).flatMap((sdk) => ["--sdk", sdkArg(sdk, options.clonesRoot ?? "")]);
    const argv = [`${server.url}${start.pathname}${start.search}`, ...specs, ...sdks, "--delay-ms", "0", ...manifest.args, "--format", "json"];
    const runtime = loopbackOnlyRuntime(scratch);
    let stdout = "";
    let stderr = "";
    const stream = (write: (text: string) => void) => ({ write: (chunk: string | Uint8Array) => (write(String(chunk)), true) }) as unknown as NodeJS.WriteStream;
    const context: CommandContext = { command: "docs-check", argv, stdout: stream((text) => (stdout += text)), stderr: stream((text) => (stderr += text)), runtime };
    const status = await run(context);
    if (!stdout.trim()) throw new Error(`docs-check on ${manifest.site} printed no report (exit ${status}): ${stderr}`);
    return { status, stderr, report: JSON.parse(stdout) as DocsReport, refused: runtime.refused };
  } finally {
    await server.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface SiteScore {
  site: string;
  findings: number;
  true: number;
  trueNotDefect: number;
  false: number;
  falseShare: number;
  unlabeled: string[];
  /** Labels whose finding is no longer produced. */
  stale: string[];
  byCode: Record<string, { true: number; "true-not-defect": number; false: number }>;
}

/** Matches findings to labels by key. */
export function scoreSite(site: string, findings: readonly Finding[], labels: PrecisionLabels): SiteScore {
  const byKey = new Map(labels.findings.map((label) => [label.key, label]));
  const keys = findingKeys(findings);
  const score: SiteScore = { site, findings: findings.length, true: 0, trueNotDefect: 0, false: 0, falseShare: 0, unlabeled: [], stale: [], byCode: {} };
  keys.forEach((key, index) => {
    const label = byKey.get(key);
    if (!label) {
      score.unlabeled.push(key);
      return;
    }
    const code = findings[index]!.code;
    const row = (score.byCode[code] ??= { true: 0, "true-not-defect": 0, false: 0 });
    row[label.verdict] += 1;
    if (label.verdict === "true") score.true += 1;
    else if (label.verdict === "true-not-defect") score.trueNotDefect += 1;
    else score.false += 1;
  });
  const produced = new Set(keys);
  score.stale = labels.findings.filter((label) => !produced.has(label.key)).map((label) => label.key);
  score.falseShare = findings.length ? score.false / findings.length : 0;
  return score;
}

export function formatScore(score: SiteScore): string {
  const codes = Object.entries(score.byCode)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, row]) => `  ${code}: true ${row.true}, true-not-defect ${row["true-not-defect"]}, false ${row.false}`);
  return [
    `${score.site}: findings ${score.findings}, true ${score.true}, true-not-defect ${score.trueNotDefect}, false ${score.false}, false share ${score.falseShare.toFixed(3)}`,
    ...codes,
    ...(score.unlabeled.length ? [`  unlabeled ${score.unlabeled.length}:`, ...score.unlabeled.map((key) => `    ${key}`)] : []),
    ...(score.stale.length ? [`  stale labels ${score.stale.length}`] : []),
  ].join("\n");
}
