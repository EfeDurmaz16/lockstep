/**
 * Git over HTTP on loopback, for tests that clone: a real node:http server in front of a directory of
 * bare repositories. `smart: false` serves the files as they are (the dumb protocol); `smart: true`
 * runs `git http-backend` as CGI with GIT_HTTP_EXPORT_ALL and uploadpack.allowFilter, which a partial
 * clone needs. Every request is recorded, so a test can count fetches. Also builds the bare repos.
 */
import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { listTree } from "./runtime-archives.js";

export interface GitHttpRequest {
  method: string;
  path: string;
  query: string;
}

export interface GitHttpServer {
  /** "http://127.0.0.1:<port>" */
  readonly url: string;
  readonly port: number;
  /** Every request in arrival order. */
  readonly requests: GitHttpRequest[];
  /** POSTs to git-upload-pack: one per fetch the client made over smart HTTP. */
  uploadPacks(): number;
  close(): Promise<void>;
}

/** An environment for git commands the helper runs itself: no system or global config, fixed identity. */
export function fixtureGitEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.test",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  };
}

function git(args: string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

export interface FixtureCommit {
  files: Record<string, string | Buffer>;
  /** Paths to delete in this commit. */
  remove?: string[];
  tag?: string;
  message?: string;
}

export interface BareRepo {
  /** The bare repository dir, `<root>/<owner>/<repo>.git`. */
  dir: string;
  /** Commit shas, in order. */
  shas: string[];
  /** Path under the server root, "/<owner>/<repo>.git". */
  path: string;
}

/**
 * A fixture folder as the files of one commit: every file under `dir`, keyed by its path relative to `dir`
 * with `prefix` in front ("packages/node/" puts the folder in a monorepo).
 */
export function fixtureFiles(dir: string, prefix = ""): Record<string, string> {
  const files = listTree(dir).filter((path) => !path.endsWith("/"));
  return Object.fromEntries(files.map((path) => [`${prefix}${path}`, readFileSync(join(dir, path), "utf8")]));
}

/**
 * Builds `<root>/<owner>/<repo>.git` from a list of commits on branch main, with annotated tags where
 * asked, and runs update-server-info so the dumb protocol can serve it.
 */
export function makeBareRepo(root: string, slug: string, commits: FixtureCommit[]): BareRepo {
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-git-fixture-"));
  try {
    const env = fixtureGitEnv(scratch);
    const work = join(scratch, "work");
    mkdirSync(work);
    git(["init", "-q", "-b", "main"], work, env);
    const shas: string[] = [];
    commits.forEach((commit, index) => {
      for (const [path, content] of Object.entries(commit.files)) {
        mkdirSync(dirname(join(work, path)), { recursive: true });
        writeFileSync(join(work, path), content);
      }
      for (const path of commit.remove ?? []) rmSync(join(work, path), { force: true });
      git(["add", "-A"], work, env);
      git(["commit", "-q", "--allow-empty", "-m", commit.message ?? `commit ${index + 1}`], work, env);
      shas.push(git(["rev-parse", "HEAD"], work, env));
      if (commit.tag) git(["tag", "-a", commit.tag, "-m", commit.tag], work, env);
    });
    const dir = join(root, `${slug}.git`);
    mkdirSync(dirname(dir), { recursive: true });
    git(["clone", "-q", "--bare", work, dir], scratch, env);
    git(["update-server-info"], dir, env);
    return { dir, shas, path: `/${slug}.git` };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Runs one CGI request through `git http-backend` and streams its answer. */
function smartHttp(root: string, req: IncomingMessage, res: ServerResponse, path: string, query: string): void {
  const env: NodeJS.ProcessEnv = {
    ...fixtureGitEnv(root),
    GIT_PROJECT_ROOT: root,
    GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: decodeURIComponent(path),
    REQUEST_METHOD: req.method ?? "GET",
    QUERY_STRING: query,
    CONTENT_TYPE: req.headers["content-type"] ?? "",
    REMOTE_ADDR: "127.0.0.1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "uploadpack.allowFilter",
    GIT_CONFIG_VALUE_0: "true",
    GIT_CONFIG_KEY_1: "uploadpack.allowAnySHA1InWant",
    GIT_CONFIG_VALUE_1: "true",
  };
  if (req.headers["content-length"]) env.CONTENT_LENGTH = req.headers["content-length"];
  if (req.headers["content-encoding"]) env.HTTP_CONTENT_ENCODING = req.headers["content-encoding"];
  if (req.headers["git-protocol"]) env.HTTP_GIT_PROTOCOL = String(req.headers["git-protocol"]);
  const child = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "ignore"] });
  req.pipe(child.stdin);
  child.stdin.on("error", () => {});
  let head = Buffer.alloc(0);
  let started = false;
  child.stdout.on("data", (chunk: Buffer) => {
    if (started) {
      res.write(chunk);
      return;
    }
    head = Buffer.concat([head, chunk]);
    const crlf = head.indexOf("\r\n\r\n");
    const lf = head.indexOf("\n\n");
    const cut = crlf >= 0 && (lf < 0 || crlf < lf) ? { at: crlf, length: 4 } : lf >= 0 ? { at: lf, length: 2 } : undefined;
    if (!cut) return;
    let status = 200;
    const headers: Record<string, string> = {};
    for (const line of head.subarray(0, cut.at).toString("latin1").split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const name = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      if (name.toLowerCase() === "status") status = Number.parseInt(value, 10) || 200;
      else headers[name] = value;
    }
    res.writeHead(status, headers);
    started = true;
    const rest = head.subarray(cut.at + cut.length);
    if (rest.length) res.write(rest);
  });
  child.on("close", () => {
    if (!started) res.writeHead(500);
    res.end();
  });
}

/** Serves a file under root as it is, for the dumb protocol. */
function staticFile(root: string, res: ServerResponse, path: string): void {
  const base = resolve(root);
  const target = resolve(base, `.${decodeURIComponent(path)}`);
  if (!target.startsWith(base + sep) || !existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(statSync(target).size) });
  createReadStream(target).pipe(res);
}

export function startGitHttpServer(root: string, options: { smart: boolean }): Promise<GitHttpServer> {
  const requests: GitHttpRequest[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    const raw = req.url ?? "/";
    const cut = raw.indexOf("?");
    const path = cut < 0 ? raw : raw.slice(0, cut);
    const query = cut < 0 ? "" : raw.slice(cut + 1);
    requests.push({ method: req.method ?? "GET", path, query });
    const smartPath = /\/(info\/refs|git-upload-pack|git-receive-pack)$/.test(path) && (path.endsWith("/info/refs") ? /service=git-/.test(query) : true);
    if (options.smart && smartPath) smartHttp(root, req, res, path, query);
    else staticFile(root, res, path);
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      done({
        url: `http://127.0.0.1:${port}`,
        port,
        requests,
        uploadPacks: () => requests.filter((request) => request.method === "POST" && request.path.endsWith("/git-upload-pack")).length,
        close: () =>
          new Promise((closed) => {
            server.close(() => closed());
            for (const socket of sockets) socket.destroy();
          }),
      });
    });
  });
}
