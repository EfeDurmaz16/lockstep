#!/usr/bin/env node
// The canary: one spec change taken through the whole release loop, the way a customer's CI runs it.
//
//   generate -> verify (v1 kit) -> pr-check (3 runs: fails, same comment, a late breaking-ok label passes)
//   -> bump --write (and a rerun that writes nothing) -> generate -> verify
//   -> sync (one rolling pull request on lockstep/<id> that keeps a sealed hand edit) -> verify on that branch
//   -> sync again (0 writes)
//
// --fake (the default) runs every GitHub call against bench's GitHub REST fake on a loopback socket, so it needs
// `pnpm build` and `pnpm build:bench`. --live runs the same steps against api.github.com and is the founder's
// (design PR 8, F5 and cut X17): it writes to the two repositories it is given and to nothing else. Agents never
// run --live.
//
// Exit 0: every step passed. 1: a step failed (the report names it). 2: the canary could not start.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "canary", "fixtures");
const LABEL = "lockstep:breaking-ok";
const FAKE_TOKEN = "lockstep-canary-token-0123456789";

const usage = `usage: node canary/run.mjs [--fake | --live] [options]

  --fake                 run against bench's GitHub fake on loopback (default)
  --live                 run against api.github.com (founder only; needs GITHUB_TOKEN)
  --api-repo <o/n>       live: the API repository the pull request is on
  --sdk-repo <o/n>       live: the SDK repository the train writes to (it must hold a generated kit)
  --pr <n>               live: the open pull request on --api-repo
  --lockstep <file>      the CLI to run (default dist/src/cli.js of this tree)
  --engine <e>           passed to pr-check, bump and sync (auto, oasdiff or native; default auto)
  --report <file>        write the step report as JSON
  --keep                 keep the scratch folder
`;

let options;
try {
  ({ values: options } = parseArgs({
    options: {
      fake: { type: "boolean" },
      live: { type: "boolean" },
      "api-repo": { type: "string" },
      "sdk-repo": { type: "string" },
      pr: { type: "string" },
      lockstep: { type: "string" },
      engine: { type: "string" },
      report: { type: "string" },
      keep: { type: "boolean" },
      help: { type: "boolean" },
    },
  }));
} catch (error) {
  process.stderr.write(`${error.message}\n${usage}`);
  process.exit(2);
}
if (options.help) {
  process.stdout.write(usage);
  process.exit(0);
}
const live = options.live === true;
if (live && options.fake) die("pass --fake or --live, not both");
if (live && (!options["api-repo"] || !options["sdk-repo"] || !options.pr || !process.env.GITHUB_TOKEN)) die("--live needs --api-repo, --sdk-repo, --pr and GITHUB_TOKEN");
const cli = resolve(options.lockstep ?? join(ROOT, "dist", "src", "cli.js"));
if (!existsSync(cli)) die(`${cli} does not exist: run pnpm build first`);
const engineArgs = options.engine ? ["--engine", options.engine] : [];

function die(message) {
  process.stderr.write(`canary: ${message}\n`);
  process.exit(2);
}

// ---------------------------------------------------------------- processes

function run(program, args, { cwd, env = {}, timeoutMs = 300_000 } = {}) {
  return new Promise((done) => {
    const child = spawn(program, args, { cwd, env: { ...baseEnv(), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

/** A clean environment: PATH and HOME only, so nothing from the caller's shell (a token, a proxy) leaks in. */
function baseEnv() {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? tmpdir(), LOCKSTEP_DISABLE_ENV_FILE: "1" };
  for (const name of ["XDG_CACHE_HOME", "LOCKSTEP_OASDIFF", "TMPDIR"]) if (process.env[name]) env[name] = process.env[name];
  return env;
}

const lockstep = (args, options) => run(process.execPath, [cli, ...args], options);
const git = (cwd, args) => run("git", ["-c", "user.name=canary", "-c", "user.email=canary@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd });

async function commitAll(cwd, message) {
  await git(cwd, ["add", "-A"]);
  await git(cwd, ["commit", "-q", "--allow-empty", "-m", message]);
  return (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
}

function filesUnder(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, base));
    else out.push(relative(base, path).split("\\").join("/"));
  }
  return out.sort();
}

function writeTree(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

// ---------------------------------------------------------------- report

const steps = [];
function record(name, ok, detail) {
  steps.push({ name, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}\n`);
  return ok;
}
const tail = (result) => `${result.stdout}\n${result.stderr}`.trim().split("\n").slice(-3).join(" | ").slice(0, 300);

// ---------------------------------------------------------------- GitHub side

/** The fake (bench's, so the build is never judged by its own test double) or the real API. */
async function githubSide() {
  if (live) {
    return {
      url: process.env.GITHUB_API_URL ?? "https://api.github.com",
      token: process.env.GITHUB_TOKEN,
      apiRepo: options["api-repo"],
      sdkRepo: options["sdk-repo"],
      pr: Number(options.pr),
      async seed() {},
      async stop() {},
    };
  }
  const fakePath = join(ROOT, "dist", "bench", "criteria", "ci-github", "github-fake.js");
  if (!existsSync(fakePath)) die(`${fakePath} does not exist: run pnpm build:bench first`);
  const { GithubFake } = await import(pathToFileURL(fakePath).href);
  const fake = new GithubFake();
  const side = {
    fake,
    url: "",
    token: FAKE_TOKEN,
    apiRepo: "acme/api",
    sdkRepo: "acme/harbor-sdk",
    pr: 0,
    async seed({ apiHeadSha, sdkFiles }) {
      fake.seedRepo(side.apiRepo, { "README.md": "# api\n" });
      side.pr = fake.seedPull(side.apiRepo, { title: "spec v2", head: "spec-v2", base: "main", headSha: apiHeadSha });
      fake.seedRepo(side.sdkRepo, sdkFiles);
      side.url = await fake.start();
      if (!side.url) side.url = fake.url;
    },
    async stop() {
      await fake.stop();
    },
  };
  return side;
}

async function api(side, method, path, body) {
  const response = await fetch(`${side.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${side.token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "lockstep-canary" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return response.status === 204 ? undefined : response.json();
}

/** Every file on a branch, read through the git data API (the same calls on the fake and on GitHub). */
async function branchFiles(side, repo, branch) {
  const ref = await api(side, "GET", `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  const commit = await api(side, "GET", `/repos/${repo}/git/commits/${ref.object.sha}`);
  const tree = await api(side, "GET", `/repos/${repo}/git/trees/${commit.tree.sha}?recursive=1`);
  if (tree.truncated) throw new Error(`${repo}@${branch}: the tree listing is truncated`);
  const files = {};
  for (const entry of tree.tree) {
    if (entry.type !== "blob") continue;
    const blob = await api(side, "GET", `/repos/${repo}/git/blobs/${entry.sha}`);
    files[entry.path] = blob.encoding === "base64" ? Buffer.from(blob.content, "base64").toString("utf8") : blob.content;
  }
  return files;
}

async function openPulls(side, repo) {
  return (await api(side, "GET", `/repos/${repo}/pulls?state=open&per_page=100`)) ?? [];
}

async function issueComments(side, repo, number) {
  return (await api(side, "GET", `/repos/${repo}/issues/${number}/comments?per_page=100`)) ?? [];
}

function actionsEnv(side, { eventPath, eventName, sha, summary, repo }) {
  writeFileSync(summary, "");
  return {
    GITHUB_ACTIONS: "true",
    CI: "true",
    GITHUB_EVENT_NAME: eventName,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: sha,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_API_URL: side.url,
    GITHUB_RUN_ID: "1",
    GITHUB_TOKEN: side.token,
  };
}

const leaked = (side, result) => side.token && (result.stdout.includes(side.token) || result.stderr.includes(side.token));

// ---------------------------------------------------------------- the loop

async function main() {
  const work = mkdtempSync(join(tmpdir(), "lockstep-canary-"));
  const side = await githubSide();
  const started = Date.now();
  try {
    const v1 = readFileSync(join(ROOT, "examples", "harbor", "openapi.yaml"), "utf8");
    const v2 = readFileSync(join(ROOT, "examples", "harbor", "openapi-v2.yaml"), "utf8");
    const baseSpec = join(work, "v1.yaml");
    writeFileSync(baseSpec, v1);

    // 1. The API repository at v1, with its kit in ./generated.
    const repo = join(work, "api");
    writeTree(repo, {
      "lockstep.yaml": readFileSync(join(FIXTURES, "lockstep.yaml"), "utf8"),
      "openapi.yaml": v1,
      ".lockstep/train.yml": readFileSync(join(FIXTURES, "train.yml"), "utf8").replace("acme/harbor-sdk", side.sdkRepo),
      ".gitignore": "node_modules/\n",
    });
    await git(repo, ["init", "-q", "-b", "main"]);
    await commitAll(repo, "api: v1 spec");
    const generated = await lockstep(["generate"], { cwd: repo });
    if (!record("generate v1", generated.code === 0, `exit ${generated.code}`)) return;
    const verified = await lockstep(["verify"], { cwd: repo });
    record("verify v1", verified.code === 0, `exit ${verified.code}: ${tail(verified)}`);
    const mainSha = await commitAll(repo, "kit: generate v1");

    // 2. The SDK repository: the v1 kit plus one hand edit, sealed by a generate run inside it.
    const sdk = join(work, "sdk");
    cpSync(join(repo, "generated"), sdk, { recursive: true });
    const edit = JSON.parse(readFileSync(join(FIXTURES, "hand-edit.json"), "utf8"));
    const edited = readFileSync(join(sdk, edit.file), "utf8").replace(edit.find, edit.replace);
    writeFileSync(join(sdk, edit.file), edited);
    const sealed = await lockstep(["generate"], { cwd: sdk });
    const sdkVerify = await lockstep(["verify", "--json"], { cwd: sdk });
    const sdkState = safeJson(sdkVerify.stdout)?.state;
    record("seal a hand edit in the SDK repo", sealed.code === 0 && sdkVerify.code === 0 && sdkState === "custom", `generate exit ${sealed.code}, verify exit ${sdkVerify.code}, state ${sdkState}`);
    const sdkFiles = Object.fromEntries(filesUnder(sdk).map((file) => [file, readFileSync(join(sdk, file), "utf8")]));

    // 3. The spec change on a pull request branch.
    await git(repo, ["checkout", "-q", "-b", "spec-v2"]);
    writeFileSync(join(repo, "openapi.yaml"), v2);
    const headSha = await commitAll(repo, "api: v2 spec");
    await side.seed({ apiHeadSha: headSha, sdkFiles });

    // 4. pr-check: a breaking change fails; a rerun edits the same comment; a label added later passes.
    const prEvent = (labels) => {
      const path = join(work, `pr-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.json`);
      writeFileSync(path, JSON.stringify({ action: "synchronize", number: side.pr, pull_request: { number: side.pr, labels: labels.map((name) => ({ name })), head: { ref: "spec-v2", sha: live ? checkSha : headSha, repo: { full_name: side.apiRepo } }, base: { ref: "main", sha: mainSha, repo: { full_name: side.apiRepo } } }, repository: { full_name: side.apiRepo } }));
      return path;
    };
    // Live: the check run and the event name the pull request's real commits; the base spec is given as a file,
    // because those commits are not in the scratch clone.
    let checkSha = headSha;
    let liveArgs = [];
    if (live) {
      const pull = await api(side, "GET", `/repos/${side.apiRepo}/pulls/${side.pr}`);
      checkSha = pull.head.sha;
      liveArgs = ["--base-spec", baseSpec];
    }
    const event = prEvent([]);
    const prCheck = () => lockstep(["pr-check", "openapi.yaml", "--write", ...liveArgs, ...engineArgs], { cwd: repo, env: actionsEnv(side, { eventPath: event, eventName: "pull_request", sha: checkSha, summary: join(work, "summary-pr.md"), repo: side.apiRepo }), timeoutMs: 180_000 });
    const comments = async () => (await issueComments(side, side.apiRepo, side.pr)).filter((comment) => /lockstep/i.test(comment.body ?? "")).length;
    const first = await prCheck();
    record("pr-check run 1 fails a breaking change", first.code === 1 && !leaked(side, first), `exit ${first.code}, ${await comments()} comment(s)${leaked(side, first) ? ", TOKEN PRINTED" : ""}: ${tail(first)}`);
    const second = await prCheck();
    const afterSecond = await comments();
    record("pr-check run 2 edits the same comment", second.code === 1 && afterSecond === 1, `exit ${second.code}, ${afterSecond} comment(s)`);
    if (side.fake) side.fake.addLabel(side.apiRepo, side.pr, LABEL);
    else await api(side, "POST", `/repos/${side.apiRepo}/issues/${side.pr}/labels`, { labels: [LABEL] });
    const third = await prCheck();
    record(`pr-check run 3 honors a late ${LABEL} label`, third.code === 0 && (await comments()) === 1, `exit ${third.code}`);

    // 5. bump --write, a rerun that writes nothing, then generate and verify.
    const bump = await lockstep(["bump", "--base-spec", baseSpec, "openapi.yaml", "--write", ...engineArgs], { cwd: repo });
    record("bump --write", bump.code === 0 && existsSync(join(repo, "generated", ".lockstep", "release.json")), `exit ${bump.code}: ${tail(bump)}`);
    const again = await lockstep(["bump", "--base-spec", baseSpec, "openapi.yaml", "--write", ...engineArgs], { cwd: repo });
    record("bump rerun writes nothing", again.code === 0 && /already bumped/i.test(again.stdout), `exit ${again.code}: ${tail(again)}`);
    const regenerated = await lockstep(["generate"], { cwd: repo });
    const reverified = await lockstep(["verify"], { cwd: repo });
    record("generate and verify after the release", regenerated.code === 0 && reverified.code === 0, `generate exit ${regenerated.code}, verify exit ${reverified.code}: ${tail(reverified)}`);
    const releaseSha = await commitAll(repo, "release: bump and regenerate");

    // 6. sync: one rolling pull request that keeps the sealed edit and passes its own verify; a rerun writes nothing.
    const pushEvent = join(work, "push.json");
    writeFileSync(pushEvent, JSON.stringify({ before: mainSha, after: releaseSha, ref: "refs/heads/spec-v2", repository: { full_name: side.apiRepo } }));
    const sync = (index) => lockstep(["sync", "openapi.yaml", "--write", "--out", join(work, `sync-${index}`), ...engineArgs], { cwd: repo, env: actionsEnv(side, { eventPath: pushEvent, eventName: "push", sha: releaseSha, summary: join(work, `summary-sync-${index}.md`), repo: side.apiRepo }), timeoutMs: 300_000 });
    if (side.fake) side.fake.clear();
    const firstSync = await sync(1);
    const pulls = (await openPulls(side, side.sdkRepo)).filter((pull) => pull.head?.ref === "lockstep/kit");
    record("sync opens one rolling pull request", firstSync.code === 0 && pulls.length === 1 && !leaked(side, firstSync), `exit ${firstSync.code}, ${pulls.length} open pull request(s) on lockstep/kit: ${tail(firstSync)}`);
    if (pulls.length === 1) {
      const branch = join(work, "branch");
      writeTree(branch, await branchFiles(side, side.sdkRepo, "lockstep/kit"));
      const branchVerify = await lockstep(["verify", "--json"], { cwd: branch });
      const report = safeJson(branchVerify.stdout);
      const kept = existsSync(join(branch, edit.file)) && readFileSync(join(branch, edit.file), "utf8").includes(edit.marker);
      const versionOf = (dir) => safeJson(existsSync(join(dir, ".lockstep", "release.json")) ? readFileSync(join(dir, ".lockstep", "release.json"), "utf8") : "")?.version;
      const branchVersion = versionOf(branch);
      const bumped = versionOf(join(repo, "generated"));
      record("the rolling pull request passes its own verify", branchVerify.code === 0 && kept && branchVersion === bumped, `verify exit ${branchVerify.code}, state ${report?.state}, hand edit ${kept ? "kept" : "LOST"}, version ${branchVersion} (bump wrote ${bumped})`);
    }
    if (side.fake) side.fake.clear();
    const secondSync = await sync(2);
    const writes = side.fake ? side.fake.writes().length : undefined;
    const pullsAfter = (await openPulls(side, side.sdkRepo)).filter((pull) => pull.head?.ref === "lockstep/kit").length;
    record("sync rerun sends no write", secondSync.code === 0 && pullsAfter === 1 && (writes === undefined || writes === 0), `exit ${secondSync.code}, ${writes ?? "not counted on live"} write(s), ${pullsAfter} open pull request(s)`);
  } finally {
    await side.stop();
    const failed = steps.filter((step) => !step.ok).length;
    const summary = { mode: live ? "live" : "fake", ok: failed === 0 && steps.length > 0, steps, seconds: Math.round((Date.now() - started) / 1000) };
    if (options.report) writeFileSync(resolve(options.report), `${JSON.stringify(summary, null, 2)}\n`);
    process.stdout.write(`canary ${summary.mode}: ${steps.length - failed} of ${steps.length} steps passed in ${summary.seconds} s${options.keep ? `; scratch kept at ${work}` : ""}\n`);
    if (!options.keep) rmSync(work, { recursive: true, force: true });
    process.exitCode = summary.ok ? 0 : 1;
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

main().catch((error) => {
  process.stderr.write(`canary: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 2;
});
