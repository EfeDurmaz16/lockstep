// A GitHub REST API fake on a real socket, written for bench from GitHub's public REST docs (repos,
// issues, issue comments, labels, pulls, git refs, commits, trees, blobs, compare, check runs). It is
// bench's own, not the product's fake, so the build is never judged by its own test double. State is
// in memory; every request is recorded.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
  authorization?: string;
}
interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  pull?: { head: string; base: string; headSha?: string };
}
interface Comment {
  id: number;
  issue: number;
  body: string;
}
interface CheckRun {
  id: number;
  name: string;
  head_sha: string;
  status: string;
  conclusion?: string;
  title?: string;
  summary?: string;
}
interface Commit {
  sha: string;
  tree: string;
  parents: string[];
  message: string;
}
interface Repo {
  defaultBranch: string;
  issues: Issue[];
  comments: Comment[];
  checkRuns: CheckRun[];
  refs: Map<string, string>;
  commits: Map<string, Commit>;
  trees: Map<string, Map<string, { sha: string; mode: string }>>;
  blobs: Map<string, string>;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");
const blobSha = (content: string): string => sha1(`blob ${Buffer.byteLength(content)}\0${content}`);
const treeSha = (entries: Map<string, { sha: string; mode: string }>): string => sha1(JSON.stringify([...entries].sort(([a], [b]) => a.localeCompare(b))));

export class GithubFake {
  readonly requests: FakeRequest[] = [];
  private readonly repos = new Map<string, Repo>();
  private server?: Server;
  private nextId = 1000;
  url = "";

  constructor(private readonly options: { readOnly?: boolean; login?: string } = {}) {}

  seedRepo(name: string, files: Record<string, string>, branch = "main"): string {
    const repo: Repo = { defaultBranch: branch, issues: [], comments: [], checkRuns: [], refs: new Map(), commits: new Map(), trees: new Map(), blobs: new Map() };
    this.repos.set(name, repo);
    const entries = new Map<string, { sha: string; mode: string }>();
    for (const [path, content] of Object.entries(files)) {
      const sha = blobSha(content);
      repo.blobs.set(sha, content);
      entries.set(path, { sha, mode: "100644" });
    }
    const tree = treeSha(entries);
    repo.trees.set(tree, entries);
    const commit: Commit = { sha: sha1(`seed ${name} ${tree}`), tree, parents: [], message: "seed" };
    repo.commits.set(commit.sha, commit);
    repo.refs.set(branch, commit.sha);
    return commit.sha;
  }

  seedPull(name: string, pull: { title: string; head: string; base: string; headSha?: string; labels?: string[] }): number {
    const repo = this.repo(name);
    const number = this.nextNumber(repo);
    repo.issues.push({ number, title: pull.title, body: "", state: "open", labels: [...(pull.labels ?? [])], pull: { head: pull.head, base: pull.base, ...(pull.headSha ? { headSha: pull.headSha } : {}) } });
    return number;
  }

  /** A label added on GitHub after the run started (no new event payload). */
  addLabel(name: string, number: number, label: string): void {
    const issue = this.repo(name).issues.find((row) => row.number === number);
    if (issue && !issue.labels.includes(label)) issue.labels.push(label);
  }

  comments(name: string): Comment[] {
    return this.repo(name).comments;
  }
  checkRuns(name: string): CheckRun[] {
    return this.repo(name).checkRuns;
  }
  issues(name: string): Issue[] {
    return this.repo(name).issues.filter((issue) => !issue.pull);
  }
  pulls(name: string): Issue[] {
    return this.repo(name).issues.filter((issue) => issue.pull);
  }
  writes(): FakeRequest[] {
    return this.requests.filter((request) => request.method !== "GET" && request.method !== "HEAD");
  }
  clear(): void {
    this.requests.length = 0;
  }

  async start(): Promise<string> {
    this.server = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let body: unknown;
        try {
          body = raw ? (JSON.parse(raw) as unknown) : undefined;
        } catch {
          body = raw;
        }
        const url = new URL(incoming.url ?? "/", "http://fake.invalid");
        const authorization = typeof incoming.headers.authorization === "string" ? incoming.headers.authorization : undefined;
        const request: FakeRequest = { method: incoming.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams), ...(body === undefined ? {} : { body }), ...(authorization ? { authorization } : {}) };
        this.requests.push(request);
        const [status, payload, headers] = this.handle(request);
        outgoing.writeHead(status, { "content-type": "application/json", ...(headers ?? {}) });
        outgoing.end(payload === undefined ? "" : JSON.stringify(payload));
      });
    });
    await new Promise<void>((resolveListen) => this.server!.listen(0, "127.0.0.1", () => resolveListen()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections?.();
    await new Promise<void>((resolveClose) => this.server!.close(() => resolveClose()));
  }

  private repo(name: string): Repo {
    const repo = this.repos.get(name);
    if (!repo) throw new Error(`fake: no repo ${name}`);
    return repo;
  }

  private nextNumber(repo: Repo): number {
    return Math.max(0, ...repo.issues.map((issue) => issue.number)) + 1;
  }

  private isAncestor(repo: Repo, ancestor: string, of: string): boolean {
    const seen = new Set<string>();
    const stack = [of];
    while (stack.length) {
      const sha = stack.pop()!;
      if (sha === ancestor) return true;
      if (seen.has(sha)) continue;
      seen.add(sha);
      stack.push(...(repo.commits.get(sha)?.parents ?? []));
    }
    return false;
  }

  private handle(request: FakeRequest): [number, unknown, Record<string, string>?] {
    const { method, path, query } = request;
    const record = isRecord(request.body) ? request.body : {};
    const fail = (status: number, message: string): [number, unknown] => [status, { message }];
    if (!request.authorization) return fail(401, "Requires authentication");
    if (method !== "GET" && this.options.readOnly) return fail(403, "Resource not accessible by integration");
    if (path === "/user" && method === "GET") return this.options.login ? [200, { login: this.options.login }] : fail(403, "Resource not accessible by integration");
    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!match) return fail(404, "Not Found");
    const name = `${match[1]}/${match[2]}`;
    const repo = this.repos.get(name);
    if (!repo) return fail(404, "Not Found");
    const rest = match[3] ?? "";
    const html = `https://github.test/${name}`;
    const page = (rows: unknown[]): [number, unknown, Record<string, string>?] => {
      const perPage = Math.min(Number(query.per_page ?? 30) || 30, 100);
      const index = Math.max(1, Number(query.page ?? 1) || 1);
      const more = index * perPage < rows.length;
      return [200, rows.slice((index - 1) * perPage, index * perPage), more ? { link: `<${this.url}${path}?per_page=${perPage}&page=${index + 1}>; rel="next"` } : {}];
    };
    const issueJson = (issue: Issue): Json => ({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      labels: issue.labels.map((label) => ({ name: label })),
      html_url: `${html}/${issue.pull ? "pull" : "issues"}/${issue.number}`,
      user: { login: "bench-bot", type: "Bot" },
      ...(issue.pull ? { pull_request: { url: `${this.url}/repos/${name}/pulls/${issue.number}` } } : {}),
    });
    const pullJson = (issue: Issue): Json => ({
      ...issueJson(issue),
      head: { ref: issue.pull!.head, sha: issue.pull!.headSha ?? repo.refs.get(issue.pull!.head) },
      base: { ref: issue.pull!.base, sha: repo.refs.get(issue.pull!.base) },
      merged_at: null,
      draft: false,
    });
    const commentJson = (comment: Comment): Json => ({ id: comment.id, body: comment.body, user: { login: "bench-bot", type: "Bot" }, html_url: `${html}/issues/${comment.issue}#issuecomment-${comment.id}` });
    const checkJson = (run: CheckRun): Json => ({ id: run.id, name: run.name, head_sha: run.head_sha, status: run.status, conclusion: run.conclusion ?? null, html_url: `${html}/runs/${run.id}`, output: { title: run.title ?? null, summary: run.summary ?? null } });
    let m: RegExpExecArray | null;

    if (rest === "" && method === "GET") return [200, { full_name: name, default_branch: repo.defaultBranch, private: false }];
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(rest))) {
      const issue = Number(m[1]);
      if (method === "GET") return page(repo.comments.filter((comment) => comment.issue === issue).map(commentJson));
      if (method === "POST") {
        if (typeof record.body !== "string") return fail(422, "Validation Failed");
        const comment = { id: this.nextId++, issue, body: record.body };
        repo.comments.push(comment);
        return [201, commentJson(comment)];
      }
    }
    if ((m = /^\/issues\/comments\/(\d+)$/.exec(rest))) {
      const comment = repo.comments.find((row) => row.id === Number(m![1]));
      if (!comment) return fail(404, "Not Found");
      if (method === "GET") return [200, commentJson(comment)];
      if (method === "PATCH") {
        if (typeof record.body !== "string") return fail(422, "Validation Failed");
        comment.body = record.body;
        return [200, commentJson(comment)];
      }
    }
    if ((m = /^\/issues\/(\d+)\/labels$/.exec(rest)) && method === "GET") {
      const issue = repo.issues.find((row) => row.number === Number(m![1]));
      return issue ? page(issue.labels.map((label) => ({ name: label }))) : fail(404, "Not Found");
    }
    if ((m = /^\/issues\/(\d+)$/.exec(rest))) {
      const issue = repo.issues.find((row) => row.number === Number(m![1]));
      if (!issue) return fail(404, "Not Found");
      if (method === "GET") return [200, issueJson(issue)];
      if (method === "PATCH") {
        if (typeof record.title === "string") issue.title = record.title;
        if (typeof record.body === "string") issue.body = record.body;
        if (record.state === "open" || record.state === "closed") issue.state = record.state;
        if (Array.isArray(record.labels)) issue.labels = record.labels.filter((label): label is string => typeof label === "string");
        return [200, issueJson(issue)];
      }
    }
    if (rest === "/issues" && method === "GET") {
      const want = query.state ?? "open";
      const labels = query.labels ? query.labels.split(",") : [];
      return page(repo.issues.filter((issue) => (want === "all" || issue.state === want) && labels.every((label) => issue.labels.includes(label))).sort((a, b) => b.number - a.number).map(issueJson));
    }
    if (rest === "/issues" && method === "POST") {
      if (typeof record.title !== "string") return fail(422, "Validation Failed");
      const issue: Issue = { number: this.nextNumber(repo), title: record.title, body: typeof record.body === "string" ? record.body : "", state: "open", labels: Array.isArray(record.labels) ? record.labels.filter((label): label is string => typeof label === "string") : [] };
      repo.issues.push(issue);
      return [201, issueJson(issue)];
    }
    if ((m = /^\/pulls\/(\d+)$/.exec(rest))) {
      const pull = repo.issues.find((row) => row.number === Number(m![1]) && row.pull);
      if (!pull) return fail(404, "Not Found");
      if (method === "GET") return [200, pullJson(pull)];
      if (method === "PATCH") {
        if (typeof record.title === "string") pull.title = record.title;
        if (typeof record.body === "string") pull.body = record.body;
        if (record.state === "open" || record.state === "closed") pull.state = record.state;
        return [200, pullJson(pull)];
      }
    }
    if (rest === "/pulls" && method === "GET") {
      const want = query.state ?? "open";
      const head = query.head?.includes(":") ? query.head.split(":").slice(1).join(":") : query.head;
      return page(repo.issues.filter((issue) => issue.pull && (want === "all" || issue.state === want) && (!head || issue.pull.head === head) && (!query.base || issue.pull.base === query.base)).sort((a, b) => b.number - a.number).map(pullJson));
    }
    if (rest === "/pulls" && method === "POST") {
      const head = typeof record.head === "string" ? record.head : "";
      const base = typeof record.base === "string" ? record.base : "";
      if (typeof record.title !== "string" || !repo.refs.has(head) || !repo.refs.has(base)) return fail(422, "Validation Failed");
      if (head === base || this.isAncestor(repo, repo.refs.get(head)!, repo.refs.get(base)!)) return fail(422, `No commits between ${base} and ${head}`);
      if (repo.issues.some((issue) => issue.pull && issue.state === "open" && issue.pull.head === head && issue.pull.base === base)) return fail(422, `A pull request already exists for ${head}.`);
      const pull: Issue = { number: this.nextNumber(repo), title: record.title, body: typeof record.body === "string" ? record.body : "", state: "open", labels: [], pull: { head, base } };
      repo.issues.push(pull);
      return [201, pullJson(pull)];
    }
    if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(rest)) && method === "GET") {
      const branch = decodeURIComponent(m[1]!);
      const sha = repo.refs.get(branch);
      return sha ? [200, { ref: `refs/heads/${branch}`, object: { type: "commit", sha } }] : fail(404, "Not Found");
    }
    if (rest === "/git/refs" && method === "POST") {
      const ref = typeof record.ref === "string" ? record.ref : "";
      const sha = typeof record.sha === "string" ? record.sha : "";
      if (!ref.startsWith("refs/heads/") || !repo.commits.has(sha)) return fail(422, "Validation Failed");
      const branch = ref.slice("refs/heads/".length);
      if (repo.refs.has(branch)) return fail(422, "Reference already exists");
      repo.refs.set(branch, sha);
      return [201, { ref, object: { type: "commit", sha } }];
    }
    if ((m = /^\/git\/refs\/heads\/(.+)$/.exec(rest)) && method === "PATCH") {
      const branch = decodeURIComponent(m[1]!);
      const current = repo.refs.get(branch);
      const sha = typeof record.sha === "string" ? record.sha : "";
      if (!current) return fail(422, "Reference does not exist");
      if (!repo.commits.has(sha)) return fail(422, "Object does not exist");
      if (!this.isAncestor(repo, current, sha) && record.force !== true) return fail(422, "Update is not a fast forward");
      repo.refs.set(branch, sha);
      return [200, { ref: `refs/heads/${branch}`, object: { type: "commit", sha } }];
    }
    if ((m = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const [from, to] = [m[1]!, m[2]!];
      if (!repo.commits.has(from) || !repo.commits.has(to)) return fail(404, "Not Found");
      return [200, { status: from === to ? "identical" : this.isAncestor(repo, from, to) ? "ahead" : this.isAncestor(repo, to, from) ? "behind" : "diverged" }];
    }
    if ((m = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const commit = repo.commits.get(m[1]!);
      return commit ? [200, { sha: commit.sha, message: commit.message, tree: { sha: commit.tree }, parents: commit.parents.map((sha) => ({ sha })) }] : fail(404, "Not Found");
    }
    if (rest === "/git/commits" && method === "POST") {
      const tree = typeof record.tree === "string" ? record.tree : "";
      const parents = Array.isArray(record.parents) ? record.parents.filter((parent): parent is string => typeof parent === "string") : [];
      if (typeof record.message !== "string" || !repo.trees.has(tree) || parents.some((parent) => !repo.commits.has(parent))) return fail(422, "Validation Failed");
      const commit: Commit = { sha: sha1(JSON.stringify({ tree, parents, message: record.message, n: this.nextId++ })), tree, parents, message: record.message };
      repo.commits.set(commit.sha, commit);
      return [201, { sha: commit.sha, message: commit.message, tree: { sha: tree }, parents: parents.map((sha) => ({ sha })) }];
    }
    if ((m = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const entries = repo.trees.get(m[1]!);
      return entries ? [200, { sha: m[1], tree: [...entries].map(([entryPath, entry]) => ({ path: entryPath, mode: entry.mode, type: "blob", sha: entry.sha })), truncated: false }] : fail(404, "Not Found");
    }
    if (rest === "/git/trees" && method === "POST") {
      const base = typeof record.base_tree === "string" ? repo.trees.get(record.base_tree) : undefined;
      if (typeof record.base_tree === "string" && !base) return fail(422, "base_tree does not exist");
      const entries = new Map(base);
      for (const item of Array.isArray(record.tree) ? record.tree.filter(isRecord) : []) {
        const itemPath = typeof item.path === "string" ? item.path : "";
        if (!itemPath) return fail(422, "Validation Failed");
        if (item.sha === null) {
          entries.delete(itemPath);
          continue;
        }
        let sha = typeof item.sha === "string" ? item.sha : "";
        if (typeof item.content === "string") {
          sha = blobSha(item.content);
          repo.blobs.set(sha, item.content);
        }
        if (!repo.blobs.has(sha)) return fail(422, `blob ${sha} does not exist`);
        entries.set(itemPath, { sha, mode: typeof item.mode === "string" ? item.mode : "100644" });
      }
      const sha = treeSha(entries);
      repo.trees.set(sha, entries);
      return [201, { sha }];
    }
    if ((m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const content = repo.blobs.get(m[1]!);
      return content === undefined ? fail(404, "Not Found") : [200, { sha: m[1], encoding: "base64", content: Buffer.from(content, "utf8").toString("base64") }];
    }
    if (rest === "/git/blobs" && method === "POST") {
      if (typeof record.content !== "string") return fail(422, "Validation Failed");
      const content = record.encoding === "base64" ? Buffer.from(record.content, "base64").toString("utf8") : record.content;
      const sha = blobSha(content);
      repo.blobs.set(sha, content);
      return [201, { sha }];
    }
    if ((m = /^\/commits\/([^/]+)\/check-runs$/.exec(rest)) && method === "GET") {
      const runs = repo.checkRuns.filter((run) => run.head_sha === m![1] && (!query.check_name || run.name === query.check_name));
      return [200, { total_count: runs.length, check_runs: runs.map(checkJson) }];
    }
    if (rest === "/check-runs" && method === "POST") {
      if (typeof record.name !== "string" || typeof record.head_sha !== "string") return fail(422, "Validation Failed");
      const output = isRecord(record.output) ? record.output : {};
      const run: CheckRun = { id: this.nextId++, name: record.name, head_sha: record.head_sha, status: typeof record.status === "string" ? record.status : "queued", ...(typeof record.conclusion === "string" ? { conclusion: record.conclusion } : {}), ...(typeof output.title === "string" ? { title: output.title } : {}), ...(typeof output.summary === "string" ? { summary: output.summary } : {}) };
      repo.checkRuns.push(run);
      return [201, checkJson(run)];
    }
    if ((m = /^\/check-runs\/(\d+)$/.exec(rest)) && method === "PATCH") {
      const run = repo.checkRuns.find((row) => row.id === Number(m![1]));
      if (!run) return fail(404, "Not Found");
      const output = isRecord(record.output) ? record.output : {};
      if (typeof record.conclusion === "string") run.conclusion = record.conclusion;
      if (typeof record.status === "string") run.status = record.status;
      if (typeof output.title === "string") run.title = output.title;
      if (typeof output.summary === "string") run.summary = output.summary;
      return [200, checkJson(run)];
    }
    return fail(404, "Not Found");
  }
}
