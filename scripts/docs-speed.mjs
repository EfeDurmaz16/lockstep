#!/usr/bin/env node
// G9-16 (design PR 9 7.2): docs-check on a synthetic 5,000-page docs site, cold and warm, with peak memory.
//
// The site is built here from the four Harbor docs pages of bench/data/plants/docs/pages (curl, Go, TypeScript,
// Python), each copied under a numbered heading, and served by the wirekit recording server on loopback with
// 150 ms per response (an ETag on every page, 304 on a matching If-None-Match). llms.txt lists every page.
// The cold run starts with an empty cache folder; the warm run uses the same folder with --reuse-pages, so pages
// stored by the cold run are read with no request. Nothing leaves the machine.
//
//   pnpm build && node scripts/docs-speed.mjs [--pages 5000] [--delay-ms 150] [--json]
//
// Gate: cold under 1,200 s, warm under 180 s, peak RSS under 1,024 MB.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : Number(args[at + 1]);
};
const PAGES = flag("--pages", 5000);
const DELAY_MS = flag("--delay-ms", 150);
const LIMITS = { coldSeconds: 1200, warmSeconds: 180, rssMb: 1024 };

const { startRecordingServer } = await import(join(ROOT, "dist/src/wirekit/server.js"));
const pagesDir = join(ROOT, "bench/data/plants/docs/pages");
const sources = readdirSync(pagesDir).filter((name) => name.endsWith(".md")).sort().map((name) => readFileSync(join(pagesDir, name), "utf8"));

const pageText = (n) => {
  const source = sources[n % sources.length];
  return source.replace(/^# (.*)$/m, `# $1 (page ${n})`);
};
/** The same page as HTML (headings, paragraphs, fenced code as pre/code), as a docs site serves next to its .md twin. */
const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const htmlText = (n) => {
  const out = ["<!doctype html><html><head><title>Harbor</title></head><body><main>"];
  const lines = pageText(n).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const code = [];
      for (i += 1; i < lines.length && !lines[i].startsWith("```"); i += 1) code.push(lines[i]);
      out.push(`<pre><code class="language-${fence[1]}">${escapeHtml(code.join("\n"))}</code></pre>`);
    } else if (/^#{1,6} /.test(line)) {
      const level = /^#+/.exec(line)[0].length;
      out.push(`<h${level}>${escapeHtml(line.slice(level + 1))}</h${level}>`);
    } else if (line.trim() && !line.startsWith("<!--")) out.push(`<p>${escapeHtml(line)}</p>`);
  }
  out.push("</main></body></html>");
  return out.join("\n");
};
const etagOf = (n) => `"p${n}-${sources[n % sources.length].length}"`;

const server = await startRecordingServer({
  responder: (request) => {
    const path = request.path;
    const page = /^\/docs\/p(\d+)(\.md)?$/.exec(path);
    if (path === "/docs/llms.txt") {
      const lines = ["# Harbor", "", "> Synthetic Harbor docs for the docs-check speed gate.", "", "## Pages", ""];
      for (let n = 0; n < PAGES; n += 1) lines.push(`- [Page ${n}](${server.url}/docs/p${n}.md)`);
      return { status: 200, headers: { "content-type": "text/plain" }, body: { text: `${lines.join("\n")}\n` }, delayMs: DELAY_MS };
    }
    if (page && Number(page[1]) < PAGES) {
      const n = Number(page[1]);
      const markdown = page[2] !== undefined;
      const etag = `${etagOf(n).slice(0, -1)}${markdown ? "m" : "h"}"`;
      const match = request.headers["if-none-match"] ?? request.headers["If-None-Match"];
      if (match === etag) return { status: 304, headers: { etag }, delayMs: DELAY_MS };
      return { status: 200, headers: { "content-type": markdown ? "text/markdown" : "text/html", etag }, body: { text: markdown ? pageText(n) : htmlText(n) }, delayMs: DELAY_MS };
    }
    return { status: 404, headers: { "content-type": "text/plain" }, body: { text: "not found" }, delayMs: DELAY_MS };
  },
});

const cache = mkdtempSync(join(tmpdir(), "ls-docs-speed-"));
const timeArgs = process.platform === "darwin" ? ["-l"] : ["-v"];
// Async: the recording server answers in this process, so the event loop must stay free while docs-check runs.
const spawnAsync = (command, argv) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
const run = async (extra) => {
  const cli = [join(ROOT, "dist/src/cli.js"), "docs-check", `${server.url}/docs/`, "--spec", join(ROOT, "examples/harbor/openapi.yaml"), "--host", "api.harbor.test", "--max-pages", String(PAGES + 10), "--no-agent-docs", "--format", "json", "--cache-dir", cache, ...extra];
  const started = performance.now();
  const result = await spawnAsync("/usr/bin/time", [...timeArgs, process.execPath, ...cli]);
  const seconds = (performance.now() - started) / 1000;
  const rss = process.platform === "darwin" ? Number(/(\d+)\s+maximum resident set size/.exec(result.stderr)?.[1] ?? NaN) / (1024 * 1024) : Number(/Maximum resident set size \(kbytes\): (\d+)/.exec(result.stderr)?.[1] ?? NaN) / 1024;
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error(`docs-check gave no JSON (exit ${result.status}): ${result.stderr.slice(0, 2000)}`);
  }
  return { seconds: Math.round(seconds * 10) / 10, rssMb: Math.round(rss), exit: result.status, pages: report.counts?.pages, examples: report.counts?.examples, checked: report.counts?.checked };
};

try {
  const cold = await run([]);
  cold.requests = server.exchanges().length;
  const warm = await run(["--reuse-pages", "60"]);
  warm.requests = server.exchanges().length - cold.requests;
  const requests = cold.requests + warm.requests;
  if (process.env.DOCS_SPEED_PATHS) console.error(server.exchanges().slice(-12).map((e) => `${e.request.method} ${e.request.path} ${e.response?.status}`).join("\n"));
  const pass = cold.seconds <= LIMITS.coldSeconds && warm.seconds <= LIMITS.warmSeconds && Math.max(cold.rssMb, warm.rssMb) <= LIMITS.rssMb && cold.pages >= PAGES;
  const out = { pages: PAGES, delayMs: DELAY_MS, cold, warm, requests, limits: LIMITS, pass };
  if (args.includes("--json")) console.log(JSON.stringify(out, null, 1));
  else {
    console.log(`docs-check on a ${PAGES}-page synthetic site, ${DELAY_MS} ms per response`);
    console.log(`  cold: ${cold.seconds} s, peak ${cold.rssMb} MB, ${cold.pages} pages, ${cold.examples} blocks, ${cold.checked} checked, ${cold.requests} requests (exit ${cold.exit})`);
    console.log(`  warm: ${warm.seconds} s, peak ${warm.rssMb} MB, ${warm.pages} pages, ${warm.requests} requests (exit ${warm.exit})`);
    console.log(`  requests served: ${requests}; ${pass ? "PASS" : "FAIL"} (cold <= ${LIMITS.coldSeconds} s, warm <= ${LIMITS.warmSeconds} s, RSS <= ${LIMITS.rssMb} MB)`);
  }
  process.exitCode = pass ? 0 : 1;
} finally {
  await server.close();
  rmSync(cache, { recursive: true, force: true });
}
