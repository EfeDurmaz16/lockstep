import { createHash } from "node:crypto";
import { bodyText, header, startRecordingServer, type RecordingServer, type Respond, type WireRequest } from "../wirekit/index.js";
import { gitBlobSha } from "./kit.js";

/**
 * An in-memory GitHub REST API for tests and local rehearsals.
 *
 * It implements only the endpoints src/github calls, with the status codes
 * and response shapes the GitHub REST reference documents for them, and it
 * records every request so a test can assert on what was sent, not on what
 * the code under test says it sent.
 *
 * Run it by hand to rehearse a live sync without touching GitHub:
 *   node dist/src/github/fake.js 4010
 *   GITHUB_API_URL=http://127.0.0.1:4010 LOCKSTEP_GITHUB_TOKEN=test lockstep sync --write
 */

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
  /** The Authorization header as received. Tests use it to prove the token was sent, and only there. */
  authorization?: string;
}

interface TreeEntry { sha: string; mode: string }
interface CommitObject { sha: string; tree: string; parents: string[]; message: string }
export interface FakeAuthor { login: string; type: "User" | "Bot" }
/** The author of what an installation token writes, as GitHub shows it. */
export const FAKE_BOT: FakeAuthor = { login: "lockstep-sync[bot]", type: "Bot" };
/** The author of comments and issues seeded as if a person wrote them. */
export const FAKE_HUMAN: FakeAuthor = { login: "octocat", type: "User" };

interface CommentObject { id: number; issue: number; body: string; user: FakeAuthor }
interface IssueObject { number: number; title: string; body: string; state: "open" | "closed"; labels: string[]; isPull: boolean; user: FakeAuthor }
interface PullObject { number: number; title: string; body: string; state: "open" | "closed"; head: string; base: string; draft: boolean; merged: boolean }
interface CheckRunObject { id: number; name: string; head_sha: string; status: string; conclusion?: string; output?: { title?: string; summary?: string; annotations: unknown[] } }

interface RepoState {
  defaultBranch: string;
  refs: Map<string, string>;
  commits: Map<string, CommitObject>;
  trees: Map<string, Map<string, TreeEntry>>;
  blobs: Map<string, string>;
  comments: CommentObject[];
  issues: IssueObject[];
  pulls: PullObject[];
  checkRuns: CheckRunObject[];
}

export interface FakeGitHubOptions {
  /** Every write answers 403, as the default token does on a pull request from a fork. */
  readOnly?: boolean;
  /**
   * Error bodies repeat the bare token from the Authorization header, without
   * the "Bearer" scheme, to prove the client redacts this token and not just
   * anything shaped like a header.
   */
  echoAuthorization?: boolean;
  /** Upper bound on per_page, to exercise pagination with small fixtures. */
  maxPerPage?: number;
  /** Mark recursive tree listings as truncated. */
  truncateTrees?: boolean;
  /**
   * The token is a user token for this login: GET /user names it, and what it
   * writes is authored by it. Unset, the token acts as an installation token:
   * GET /user answers 403 and writes are authored by FAKE_BOT.
   */
  tokenLogin?: string;
}

function sha1(value: unknown): string {
  return createHash("sha1").update(JSON.stringify(value)).digest("hex");
}

function treeSha(entries: Map<string, TreeEntry>): string {
  return sha1([...entries].sort(([a], [b]) => a.localeCompare(b)));
}

export class FakeGitHub {
  readonly requests: RecordedRequest[] = [];
  readonly options: FakeGitHubOptions;
  private readonly repos = new Map<string, RepoState>();
  private server?: RecordingServer;
  private nextId = 1000;
  url = "";

  constructor(options: FakeGitHubOptions = {}) {
    this.options = options;
  }

  private repo(name: string): RepoState {
    let state = this.repos.get(name);
    if (!state) {
      state = { defaultBranch: "main", refs: new Map(), commits: new Map(), trees: new Map(), blobs: new Map(), comments: [], issues: [], pulls: [], checkRuns: [] };
      this.repos.set(name, state);
    }
    return state;
  }

  /** Create a repository with one commit on `branch` holding `files`. Returns the commit sha. */
  seedRepo(name: string, files: Record<string, string> = {}, branch = "main"): string {
    const state = this.repo(name);
    state.defaultBranch = branch;
    return this.commitFiles(name, branch, files, "seed");
  }

  /** Add a commit on a branch that replaces the given files. Simulates a human pushing. */
  commitFiles(name: string, branch: string, files: Record<string, string>, message: string): string {
    const state = this.repo(name);
    const parent = state.refs.get(branch);
    const entries = new Map(parent ? state.trees.get(state.commits.get(parent)?.tree ?? "") : undefined);
    for (const [path, content] of Object.entries(files)) {
      const sha = gitBlobSha(content);
      state.blobs.set(sha, content);
      entries.set(path, { sha, mode: "100644" });
    }
    const tree = treeSha(entries);
    state.trees.set(tree, entries);
    const commit: CommitObject = { sha: "", tree, parents: parent ? [parent] : [], message };
    commit.sha = sha1({ tree, parents: commit.parents, message });
    state.commits.set(commit.sha, commit);
    state.refs.set(branch, commit.sha);
    return commit.sha;
  }

  /**
   * Merge `from` into `into` with a merge commit whose first parent is the tip
   * of `into`, as GitHub's "Update branch" button does. Files only on `from`
   * are added. Returns the merge commit sha.
   */
  mergeBranch(name: string, into: string, from: string, message: string): string {
    const state = this.repo(name);
    const ours = state.refs.get(into);
    const theirs = state.refs.get(from);
    if (!ours || !theirs) throw new Error(`no branch ${ours ? from : into} in ${name}`);
    const entries = new Map(state.trees.get(state.commits.get(ours)?.tree ?? ""));
    for (const [path, entry] of state.trees.get(state.commits.get(theirs)?.tree ?? "") ?? []) if (!entries.has(path)) entries.set(path, entry);
    const tree = treeSha(entries);
    state.trees.set(tree, entries);
    const parents = [ours, theirs];
    const commit: CommitObject = { sha: sha1({ tree, parents, message }), tree, parents, message };
    state.commits.set(commit.sha, commit);
    state.refs.set(into, commit.sha);
    return commit.sha;
  }

  /** Create an issue or pull request record directly, as if a human had opened it. */
  seedIssue(name: string, issue: { title: string; body?: string; labels?: string[]; isPull?: boolean; author?: FakeAuthor }): number {
    const state = this.repo(name);
    const number = Math.max(0, ...state.issues.map((row) => row.number), ...state.pulls.map((row) => row.number)) + 1;
    state.issues.push({ number, title: issue.title, body: issue.body ?? "", state: "open", labels: issue.labels ?? [], isPull: issue.isPull ?? false, user: issue.author ?? FAKE_HUMAN });
    return number;
  }

  /** A comment, written by a person unless `author` says otherwise. */
  seedComment(name: string, issue: number, body: string, author: FakeAuthor = FAKE_HUMAN): number {
    const id = this.nextId++;
    this.repo(name).comments.push({ id, issue, body, user: author });
    return id;
  }

  /** Who the token writes as. */
  get writer(): FakeAuthor {
    return this.options.tokenLogin ? { login: this.options.tokenLogin, type: "User" } : FAKE_BOT;
  }

  // Read access to state, for assertions.
  comments(name: string): CommentObject[] { return this.repo(name).comments; }
  issues(name: string): IssueObject[] { return this.repo(name).issues.filter((issue) => !issue.isPull); }
  pulls(name: string): PullObject[] { return this.repo(name).pulls; }
  checkRuns(name: string): CheckRunObject[] { return this.repo(name).checkRuns; }
  branchSha(name: string, branch: string): string | undefined { return this.repo(name).refs.get(branch); }
  closePull(name: string, number: number): void {
    const pull = this.repo(name).pulls.find((row) => row.number === number);
    if (pull) pull.state = "closed";
  }

  /** Files on a branch, path to content. */
  filesOn(name: string, branch: string): Record<string, string> {
    const state = this.repo(name);
    const commit = state.commits.get(state.refs.get(branch) ?? "");
    const out: Record<string, string> = {};
    for (const [path, entry] of state.trees.get(commit?.tree ?? "") ?? []) out[path] = state.blobs.get(entry.sha) ?? "";
    return out;
  }

  commitOn(name: string, branch: string): CommitObject | undefined {
    const state = this.repo(name);
    return state.commits.get(state.refs.get(branch) ?? "");
  }

  /** Requests that change state. A dry run must leave this empty. */
  writes(): RecordedRequest[] {
    return this.requests.filter((request) => request.method !== "GET");
  }

  clearRequests(): void {
    this.requests.length = 0;
  }

  /** Listens on the one wirekit recording server (src/wirekit/server.ts); the fake is its responder. */
  async start(port = 0): Promise<string> {
    this.server = await startRecordingServer({ port, maxBodyBytes: 64 * 1024 * 1024, responder: (wire) => this.handle(wire) });
    this.url = this.server.url;
    return this.url;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    await server.close();
    this.server = undefined;
  }

  /** True when `ancestor` is `descendant` or is reachable from it through parents. */
  private isAncestor(state: RepoState, ancestor: string, descendant: string): boolean {
    const queue = [descendant];
    const seen = new Set<string>();
    while (queue.length) {
      const at = queue.pop() ?? "";
      if (at === ancestor) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      queue.push(...(state.commits.get(at)?.parents ?? []));
    }
    return false;
  }

  private handle(wire: WireRequest): Respond {
    const url = new URL(`${wire.path}${wire.query ? `?${wire.query}` : ""}`, "http://fake");
    const raw = bodyText(wire);
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    const method = wire.method;
    const query = Object.fromEntries(url.searchParams);
    const authorization = header(wire, "authorization");
    this.requests.push({ method, path: url.pathname, query, ...(body === undefined ? {} : { body }), ...(authorization ? { authorization } : {}) });

    let answer: Respond = { status: 500, body: { json: { message: "the fake answered nothing" } } };
    const send = (status: number, payload: unknown, headers: Record<string, string> = {}): void => {
      answer = { status, headers: { "content-type": "application/json", ...headers }, ...(payload === undefined ? {} : { body: { json: payload } }) };
    };
    const fail = (status: number, message: string): void => {
      const bare = authorization?.replace(/^(?:Bearer|token)\s+/i, "");
      send(status, { message: this.options.echoAuthorization ? `${message}: bad credentials ${bare ?? "(none)"}` : message });
    };

    const route = (): void => {
      if (!authorization) return fail(401, "Requires authentication");
      if (method !== "GET" && this.options.readOnly) return fail(403, "Resource not accessible by integration");

      if (url.pathname === "/user" && method === "GET") {
        return this.options.tokenLogin ? send(200, { login: this.options.tokenLogin, type: "User" }) : fail(403, "Resource not accessible by integration");
      }
      const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
      if (!match) return fail(404, "Not Found");
      const name = `${match[1]}/${match[2]}`;
      const state = this.repos.get(name);
      if (!state) return fail(404, "Not Found");
      const rest = match[3] ?? "";
      const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      const htmlBase = `https://github.test/${name}`;

      const page = <T>(rows: T[]): void => {
        const perPage = Math.min(Number(query.per_page ?? 30) || 30, this.options.maxPerPage ?? 100);
        const index = Math.max(1, Number(query.page ?? 1) || 1);
        const slice = rows.slice((index - 1) * perPage, index * perPage);
        const more = index * perPage < rows.length;
        send(200, slice, more ? { link: `<${this.url}${url.pathname}?page=${index + 1}>; rel="next"` } : {});
      };
      const issueJson = (issue: IssueObject): Record<string, unknown> => ({
        number: issue.number,
        title: issue.title,
        body: issue.body,
        state: issue.state,
        labels: issue.labels.map((label) => ({ name: label })),
        user: issue.user,
        html_url: `${htmlBase}/issues/${issue.number}`,
        ...(issue.isPull ? { pull_request: {} } : {}),
      });
      const pullJson = (pull: PullObject): Record<string, unknown> => ({
        number: pull.number,
        title: pull.title,
        body: pull.body,
        state: pull.state,
        draft: pull.draft,
        merged_at: pull.merged ? "2026-01-01T00:00:00Z" : null,
        html_url: `${htmlBase}/pull/${pull.number}`,
        head: { ref: pull.head, sha: state.refs.get(pull.head) },
        base: { ref: pull.base },
      });
      const commentJson = (comment: CommentObject): Record<string, unknown> => ({
        id: comment.id,
        body: comment.body,
        user: comment.user,
        html_url: `${htmlBase}/issues/${comment.issue}#issuecomment-${comment.id}`,
      });
      const checkJson = (run: CheckRunObject): Record<string, unknown> => ({
        id: run.id,
        name: run.name,
        head_sha: run.head_sha,
        status: run.status,
        conclusion: run.conclusion ?? null,
        html_url: `${htmlBase}/runs/${run.id}`,
      });
      const nextNumber = (): number => Math.max(0, ...state.issues.map((issue) => issue.number), ...state.pulls.map((pull) => pull.number)) + 1;

      let m: RegExpExecArray | null;

      if (rest === "" && method === "GET") return send(200, { full_name: name, default_branch: state.defaultBranch });

      // Issue comments
      if ((m = /^\/issues\/(\d+)\/comments$/.exec(rest))) {
        const issue = Number(m[1]);
        if (method === "GET") return page(state.comments.filter((comment) => comment.issue === issue).map(commentJson));
        if (method === "POST") {
          if (typeof record.body !== "string") return fail(422, "Validation Failed");
          const comment: CommentObject = { id: this.nextId++, issue, body: record.body, user: this.writer };
          state.comments.push(comment);
          return send(201, commentJson(comment));
        }
      }
      if ((m = /^\/issues\/comments\/(\d+)$/.exec(rest)) && method === "PATCH") {
        const comment = state.comments.find((row) => row.id === Number(m?.[1]));
        if (!comment) return fail(404, "Not Found");
        if (typeof record.body !== "string") return fail(422, "Validation Failed");
        comment.body = record.body;
        return send(200, commentJson(comment));
      }

      // Issues
      if (rest === "/issues" && method === "GET") {
        const wantState = query.state ?? "open";
        const labels = query.labels ? query.labels.split(",") : [];
        const rows = state.issues
          .filter((issue) => wantState === "all" || issue.state === wantState)
          .filter((issue) => labels.every((label) => issue.labels.includes(label)))
          .sort((a, b) => b.number - a.number);
        return page(rows.map(issueJson));
      }
      if (rest === "/issues" && method === "POST") {
        if (typeof record.title !== "string") return fail(422, "Validation Failed");
        const issue: IssueObject = {
          number: nextNumber(),
          title: record.title,
          body: typeof record.body === "string" ? record.body : "",
          state: "open",
          labels: Array.isArray(record.labels) ? record.labels.filter((label): label is string => typeof label === "string") : [],
          isPull: false,
          user: this.writer,
        };
        state.issues.push(issue);
        return send(201, issueJson(issue));
      }
      if ((m = /^\/issues\/(\d+)$/.exec(rest)) && method === "PATCH") {
        const issue = state.issues.find((row) => row.number === Number(m?.[1]));
        if (!issue) return fail(404, "Not Found");
        if (typeof record.title === "string") issue.title = record.title;
        if (typeof record.body === "string") issue.body = record.body;
        if (record.state === "open" || record.state === "closed") issue.state = record.state;
        return send(200, issueJson(issue));
      }

      // Pull requests
      if (rest === "/pulls" && method === "GET") {
        const wantState = query.state ?? "open";
        const head = query.head?.includes(":") ? query.head.split(":").slice(1).join(":") : query.head;
        const rows = state.pulls
          .filter((pull) => wantState === "all" || pull.state === wantState)
          .filter((pull) => !head || pull.head === head)
          .filter((pull) => !query.base || pull.base === query.base)
          .sort((a, b) => b.number - a.number);
        return page(rows.map(pullJson));
      }
      if (rest === "/pulls" && method === "POST") {
        const head = typeof record.head === "string" ? record.head : "";
        const base = typeof record.base === "string" ? record.base : "";
        if (typeof record.title !== "string" || !head || !base) return fail(422, "Validation Failed");
        if (!state.refs.has(head) || !state.refs.has(base)) return fail(422, "Validation Failed: head or base does not exist");
        // GitHub answers 422 when the head has nothing the base lacks, which includes head == base.
        if (head === base || this.isAncestor(state, state.refs.get(head) ?? "", state.refs.get(base) ?? "")) {
          return send(422, { message: "Validation Failed", errors: [{ resource: "PullRequest", code: "custom", message: `No commits between ${base} and ${head}` }] });
        }
        if (state.pulls.some((pull) => pull.state === "open" && pull.head === head && pull.base === base)) {
          return send(422, { message: "Validation Failed", errors: [{ message: `A pull request already exists for ${match[1]}:${head}.` }] });
        }
        const pull: PullObject = { number: nextNumber(), title: record.title, body: typeof record.body === "string" ? record.body : "", state: "open", head, base, draft: record.draft === true, merged: false };
        state.pulls.push(pull);
        return send(201, pullJson(pull));
      }
      if ((m = /^\/pulls\/(\d+)$/.exec(rest)) && method === "PATCH") {
        const pull = state.pulls.find((row) => row.number === Number(m?.[1]));
        if (!pull) return fail(404, "Not Found");
        if (typeof record.title === "string") pull.title = record.title;
        if (typeof record.body === "string") pull.body = record.body;
        if (record.state === "open" || record.state === "closed") pull.state = record.state;
        return send(200, pullJson(pull));
      }

      // Git refs
      if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(rest)) && method === "GET") {
        const branch = decodeURIComponent(m[1] ?? "");
        const sha = state.refs.get(branch);
        if (!sha) return fail(404, "Not Found");
        return send(200, { ref: `refs/heads/${branch}`, object: { type: "commit", sha } });
      }
      if (rest === "/git/refs" && method === "POST") {
        const ref = typeof record.ref === "string" ? record.ref : "";
        const sha = typeof record.sha === "string" ? record.sha : "";
        if (!ref.startsWith("refs/heads/") || !state.commits.has(sha)) return fail(422, "Validation Failed");
        const branch = ref.slice("refs/heads/".length);
        if (state.refs.has(branch)) return fail(422, "Reference already exists");
        state.refs.set(branch, sha);
        return send(201, { ref, object: { type: "commit", sha } });
      }
      if ((m = /^\/git\/refs\/heads\/(.+)$/.exec(rest)) && method === "PATCH") {
        const branch = decodeURIComponent(m[1] ?? "");
        const current = state.refs.get(branch);
        const sha = typeof record.sha === "string" ? record.sha : "";
        if (!current) return fail(422, "Reference does not exist");
        const next = state.commits.get(sha);
        if (!next) return fail(422, "Object does not exist");
        if (!this.isAncestor(state, current, sha) && record.force !== true) return fail(422, "Update is not a fast forward");
        state.refs.set(branch, sha);
        return send(200, { ref: `refs/heads/${branch}`, object: { type: "commit", sha } });
      }

      // compare/BASE...HEAD: "ahead" when HEAD contains BASE, "behind" when BASE contains HEAD.
      if ((m = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(rest)) && method === "GET") {
        const from = m[1] ?? "";
        const to = m[2] ?? "";
        if (!state.commits.has(from) || !state.commits.has(to)) return fail(404, "Not Found");
        const status = from === to ? "identical" : this.isAncestor(state, from, to) ? "ahead" : this.isAncestor(state, to, from) ? "behind" : "diverged";
        return send(200, { status });
      }

      // Git objects
      if ((m = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
        const commit = state.commits.get(m[1] ?? "");
        if (!commit) return fail(404, "Not Found");
        return send(200, { sha: commit.sha, message: commit.message, tree: { sha: commit.tree }, parents: commit.parents.map((sha) => ({ sha })) });
      }
      if (rest === "/git/commits" && method === "POST") {
        const tree = typeof record.tree === "string" ? record.tree : "";
        const parents = Array.isArray(record.parents) ? record.parents.filter((parent): parent is string => typeof parent === "string") : [];
        if (typeof record.message !== "string" || !state.trees.has(tree) || parents.some((parent) => !state.commits.has(parent))) return fail(422, "Validation Failed");
        const commit: CommitObject = { sha: sha1({ tree, parents, message: record.message }), tree, parents, message: record.message };
        state.commits.set(commit.sha, commit);
        return send(201, { sha: commit.sha, message: commit.message, tree: { sha: tree }, parents: parents.map((sha) => ({ sha })) });
      }
      if ((m = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
        const entries = state.trees.get(m[1] ?? "");
        if (!entries) return fail(404, "Not Found");
        return send(200, {
          sha: m[1],
          tree: [...entries].map(([path, entry]) => ({ path, mode: entry.mode, type: "blob", sha: entry.sha })),
          truncated: this.options.truncateTrees === true,
        });
      }
      if (rest === "/git/trees" && method === "POST") {
        const base = typeof record.base_tree === "string" ? state.trees.get(record.base_tree) : undefined;
        if (typeof record.base_tree === "string" && !base) return fail(422, "base_tree does not exist");
        const entries = new Map(base);
        for (const item of Array.isArray(record.tree) ? (record.tree as Array<Record<string, unknown>>) : []) {
          const path = typeof item.path === "string" ? item.path : "";
          if (!path) return fail(422, "Validation Failed");
          if (item.sha === null) {
            if (!entries.delete(path)) return fail(422, `cannot delete ${path}: it is not in the tree`);
            continue;
          }
          let sha = typeof item.sha === "string" ? item.sha : "";
          if (typeof item.content === "string") {
            sha = gitBlobSha(item.content);
            state.blobs.set(sha, item.content);
          }
          if (!state.blobs.has(sha)) return fail(422, `blob ${sha} does not exist`);
          entries.set(path, { sha, mode: typeof item.mode === "string" ? item.mode : "100644" });
        }
        const sha = treeSha(entries);
        state.trees.set(sha, entries);
        return send(201, { sha });
      }
      if ((m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
        const content = state.blobs.get(m[1] ?? "");
        if (content === undefined) return fail(404, "Not Found");
        return send(200, { sha: m[1], encoding: "base64", content: Buffer.from(content, "utf8").toString("base64") });
      }
      if (rest === "/git/blobs" && method === "POST") {
        if (typeof record.content !== "string") return fail(422, "Validation Failed");
        const content = record.encoding === "base64" ? Buffer.from(record.content, "base64").toString("utf8") : record.content;
        const sha = gitBlobSha(content);
        state.blobs.set(sha, content);
        return send(201, { sha });
      }

      // Check runs
      if ((m = /^\/commits\/([^/]+)\/check-runs$/.exec(rest)) && method === "GET") {
        const runs = state.checkRuns.filter((run) => run.head_sha === m?.[1] && (!query.check_name || run.name === query.check_name));
        return send(200, { total_count: runs.length, check_runs: runs.map(checkJson) });
      }
      if (rest === "/check-runs" && method === "POST") {
        if (typeof record.name !== "string" || typeof record.head_sha !== "string") return fail(422, "Validation Failed");
        const output = (record.output ?? {}) as { title?: string; summary?: string; annotations?: unknown[] };
        if (Array.isArray(output.annotations) && output.annotations.length > 50) return fail(422, "Only 50 annotations per request");
        const run: CheckRunObject = {
          id: this.nextId++,
          name: record.name,
          head_sha: record.head_sha,
          status: typeof record.status === "string" ? record.status : "queued",
          ...(typeof record.conclusion === "string" ? { conclusion: record.conclusion } : {}),
          output: { title: output.title, summary: output.summary, annotations: [...(output.annotations ?? [])] },
        };
        state.checkRuns.push(run);
        return send(201, checkJson(run));
      }
      if ((m = /^\/check-runs\/(\d+)$/.exec(rest)) && method === "PATCH") {
        const run = state.checkRuns.find((row) => row.id === Number(m?.[1]));
        if (!run) return fail(404, "Not Found");
        const output = (record.output ?? {}) as { title?: string; summary?: string; annotations?: unknown[] };
        if (Array.isArray(output.annotations) && output.annotations.length > 50) return fail(422, "Only 50 annotations per request");
        if (typeof record.conclusion === "string") run.conclusion = record.conclusion;
        if (typeof record.status === "string") run.status = record.status;
        run.output = {
          title: output.title ?? run.output?.title,
          summary: output.summary ?? run.output?.summary,
          annotations: [...(run.output?.annotations ?? []), ...(output.annotations ?? [])],
        };
        return send(200, checkJson(run));
      }

      return fail(404, "Not Found");
    };
    route();
    return answer;
  }
}

const invokedDirectly = process.argv[1]?.endsWith("/github/fake.js");
if (invokedDirectly) {
  const fake = new FakeGitHub();
  for (const name of process.argv.slice(3)) fake.seedRepo(name, { "README.md": `# ${name}\n` });
  void fake.start(Number(process.argv[2] ?? 4010)).then((url) => {
    process.stdout.write(`fake GitHub API on ${url}\n`);
  });
}
