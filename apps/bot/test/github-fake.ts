// A recorded-shape fake of the six GitHub REST endpoints the App calls.
// Response bodies follow the shapes in GitHub's REST reference (API version
// 2026-03-10). It enforces what GitHub enforces, so a test fails if the App
// asks for the wrong thing:
//
//   - the token endpoint only accepts an RS256 JWT that verifies against the
//     App's public key, with iss, iat, and exp inside GitHub's limits
//   - an installation token only reaches the repositories it was minted for
//     (404 otherwise, as GitHub answers for an inaccessible repository)
//   - an installation token only carries the permissions it was minted with
//     (403 "Resource not accessible by integration" otherwise)
//   - workflow_dispatch needs a workflow that exists and accepts exactly the
//     declared inputs (404 and 422 otherwise)
//
// It is the seventh endpoint too: GET .../commits/{ref}/check-runs, which the
// App uses to find a check run it created but never heard back about.

import { type KeyObject, createPublicKey, verify } from "node:crypto";

type Permission = "read" | "write";

export type FakeRepo = { id: number; defaultBranch: string; workflows: string[]; installationId: number };

export type RecordedRequest = { method: string; path: string; auth: string; body: Record<string, unknown> | null };

type Token = { installationId: number; repositories: Set<string>; permissions: Record<string, Permission> };

export type FakeRun = { id: number; repo: string; workflow: string; ref: string; inputs: Record<string, string>; status: string; conclusion: string | null; attempt: number };

export type FakeCheckRun = { id: number; repo: string; name: string; head_sha: string; external_id: string; status: string; conclusion: string | null; output: { title: string; summary: string }; updates: number };

const DECLARED_INPUTS = ["lockstep_event"];

function respond(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

function b64urlJson(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

export class GitHubFake {
  readonly requests: RecordedRequest[] = [];
  readonly runs = new Map<number, FakeRun>();
  readonly checkRuns = new Map<number, FakeCheckRun>();
  readonly tokens = new Map<string, Token>();
  readonly failNext = new Map<string, number | { status: number; headers: Record<string, string> }>(); // "POST /repos/acme/docs/..." -> status
  // Like failNext, but every request to the key fails until it is deleted:
  // an outage, not a blip.
  readonly down = new Map<string, number>();
  // Requests to these keys take effect, then answer 502 as if the response
  // was lost on the way back: GitHub did the work, the caller cannot tell.
  readonly loseResponse = new Set<string>();
  // Requests to these "METHOD /path" keys never answer; they end only when the
  // caller's AbortSignal fires, like a stalled connection.
  readonly hang = new Set<string>();
  // Runs after a GET of a workflow run has been answered.
  onGetRun: ((run: FakeRun) => void) | null = null;
  // Runs after a dispatch is accepted and before its response is returned, to
  // model a run that finishes (and whose webhook arrives) before the App's
  // dispatch call has even returned.
  onDispatch: ((run: FakeRun) => Promise<void>) | null = null;
  readonly #publicKey: KeyObject;
  #nextToken = 1;
  #nextRun = 9_000_001;
  #nextCheck = 7_000_001;

  constructor(
    readonly repos: Record<string, FakeRepo>,
    readonly installations: Set<number>,
    publicKeyPem: string,
    readonly issuer: string,
    readonly nowSeconds: () => number,
  ) {
    this.#publicKey = createPublicKey(publicKeyPem);
  }

  requestsTo(method: string, pattern: RegExp): RecordedRequest[] {
    return this.requests.filter((request) => request.method === method && pattern.test(request.path));
  }

  completeRun(runId: number, conclusion: string): void {
    const run = this.runs.get(runId);
    if (run === undefined) throw new Error(`no run ${runId}`);
    run.status = "completed";
    run.conclusion = conclusion;
  }

  runFor(repo: string): FakeRun {
    const run = [...this.runs.values()].find((item) => item.repo === repo);
    if (run === undefined) throw new Error(`no run in ${repo}`);
    return run;
  }

  readonly fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const auth = headers.get("authorization") ?? "";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const path = url.pathname;
    this.requests.push({ method, path, auth, body });

    if (headers.get("x-github-api-version") !== "2026-03-10") return respond(400, { message: "missing or unsupported X-GitHub-Api-Version" });
    if (headers.get("accept") !== "application/vnd.github+json") return respond(415, { message: "Unsupported Accept" });
    if (!headers.get("user-agent")) return respond(403, { message: "Request forbidden by administrative rules. Please make sure your request has a User-Agent header" });

    if (this.hang.has(`${method} ${path}`)) {
      const signal = init.signal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }
    const outage = this.down.get(`${method} ${path}`);
    if (outage !== undefined) return respond(outage, { message: "Server Error" });
    const forced = this.failNext.get(`${method} ${path}`);
    if (forced !== undefined) {
      this.failNext.delete(`${method} ${path}`);
      if (typeof forced === "number") return respond(forced, { message: "Server Error" });
      return new Response(JSON.stringify({ message: "API rate limit exceeded for installation." }), {
        status: forced.status,
        headers: { "content-type": "application/json", ...forced.headers },
      });
    }

    const answer = await this.#route(method, path, url, auth, body);
    if (this.loseResponse.has(`${method} ${path}`)) {
      this.loseResponse.delete(`${method} ${path}`);
      return respond(502, { message: "Server Error" });
    }
    return answer;
  };

  async #route(method: string, path: string, url: URL, auth: string, body: Record<string, unknown> | null): Promise<Response> {
    const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (tokenMatch !== null && method === "POST") return this.#mintToken(Number(tokenMatch[1]), auth, body);

    const token = this.tokens.get(auth.replace(/^Bearer /, ""));
    if (token === undefined) return respond(401, { message: "Bad credentials" });

    const repoMatch = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (repoMatch === null) return respond(404, { message: "Not Found" });
    const fullName = `${decodeURIComponent(repoMatch[1] as string)}/${decodeURIComponent(repoMatch[2] as string)}`;
    const rest = repoMatch[3] ?? "";
    const repo = this.repos[fullName];
    if (repo === undefined || !token.repositories.has(fullName.split("/")[1]?.toLowerCase() ?? "") || repo.installationId !== token.installationId) {
      return respond(404, { message: "Not Found" });
    }
    const can = (permission: string, level: Permission): boolean => {
      const granted = token.permissions[permission];
      return granted === "write" || (level === "read" && granted === "read");
    };
    const denied = () => respond(403, { message: "Resource not accessible by integration" });

    if (rest === "" && method === "GET") {
      if (!can("metadata", "read")) return denied();
      return respond(200, { id: repo.id, name: fullName.split("/")[1], full_name: fullName, private: false, default_branch: repo.defaultBranch });
    }

    const dispatchMatch = /^\/actions\/workflows\/([^/]+)\/dispatches$/.exec(rest);
    if (dispatchMatch !== null && method === "POST") {
      if (!can("actions", "write")) return denied();
      const workflow = decodeURIComponent(dispatchMatch[1] as string);
      if (!repo.workflows.includes(workflow)) return respond(404, { message: "Not Found" });
      if (body === null || typeof body.ref !== "string") return respond(422, { message: "Invalid request.\n\n\"ref\" wasn't supplied." });
      const inputs = (body.inputs ?? {}) as Record<string, string>;
      const unexpected = Object.keys(inputs).filter((key) => !DECLARED_INPUTS.includes(key));
      if (unexpected.length > 0) return respond(422, { message: `Unexpected inputs provided: ${JSON.stringify(unexpected)}` });
      if (Object.values(inputs).some((value) => typeof value !== "string")) return respond(422, { message: "inputs must be strings" });
      const id = this.#nextRun++;
      const run: FakeRun = { id, repo: fullName, workflow, ref: body.ref, inputs, status: "queued", conclusion: null, attempt: 1 };
      this.runs.set(id, run);
      if (this.onDispatch !== null) await this.onDispatch(run);
      return respond(200, {
        workflow_run_id: id,
        run_url: `https://api.github.com/repos/${fullName}/actions/runs/${id}`,
        html_url: `https://github.com/${fullName}/actions/runs/${id}`,
      });
    }

    const runMatch = /^\/actions\/runs\/(\d+)$/.exec(rest);
    if (runMatch !== null && method === "GET") {
      if (!can("actions", "read")) return denied();
      const run = this.runs.get(Number(runMatch[1]));
      if (run === undefined || run.repo !== fullName) return respond(404, { message: "Not Found" });
      const answer = respond(200, {
        id: run.id,
        name: "lockstep",
        event: "workflow_dispatch",
        status: run.status,
        conclusion: run.conclusion,
        run_attempt: run.attempt,
        html_url: `https://github.com/${fullName}/actions/runs/${run.id}`,
        path: `.github/workflows/${run.workflow}`,
      });
      this.onGetRun?.(run);
      return answer;
    }

    if (rest === "/check-runs" && method === "POST") {
      if (!can("checks", "write")) return denied();
      if (body === null || typeof body.name !== "string" || typeof body.head_sha !== "string") return respond(422, { message: "Invalid request." });
      const id = this.#nextCheck++;
      const check: FakeCheckRun = {
        id,
        repo: fullName,
        name: body.name,
        head_sha: body.head_sha,
        external_id: String(body.external_id ?? ""),
        status: String(body.status ?? "queued"),
        conclusion: typeof body.conclusion === "string" ? body.conclusion : null,
        output: body.output as FakeCheckRun["output"],
        updates: 0,
      };
      this.checkRuns.set(id, check);
      return respond(201, { id, head_sha: check.head_sha, name: check.name, status: check.status, conclusion: check.conclusion, external_id: check.external_id, html_url: `https://github.com/${fullName}/runs/${id}` });
    }

    const listMatch = /^\/commits\/([^/]+)\/check-runs$/.exec(rest);
    if (listMatch !== null && method === "GET") {
      if (!can("checks", "read")) return denied();
      const ref = decodeURIComponent(listMatch[1] as string);
      const name = url.searchParams.get("check_name");
      const found = [...this.checkRuns.values()].filter((check) => check.repo === fullName && check.head_sha === ref && (name === null || check.name === name));
      return respond(200, {
        total_count: found.length,
        check_runs: found.map((check) => ({ id: check.id, head_sha: check.head_sha, name: check.name, external_id: check.external_id, status: check.status, conclusion: check.conclusion })),
      });
    }

    const checkMatch = /^\/check-runs\/(\d+)$/.exec(rest);
    if (checkMatch !== null && method === "PATCH") {
      if (!can("checks", "write")) return denied();
      const check = this.checkRuns.get(Number(checkMatch[1]));
      if (check === undefined || check.repo !== fullName) return respond(404, { message: "Not Found" });
      if (body?.status === "completed" && typeof body.conclusion !== "string") return respond(422, { message: "conclusion is required when status is completed" });
      check.status = String(body?.status ?? check.status);
      check.conclusion = typeof body?.conclusion === "string" ? body.conclusion : check.conclusion;
      if (body?.output !== undefined) check.output = body.output as FakeCheckRun["output"];
      check.updates += 1;
      return respond(200, { id: check.id, status: check.status, conclusion: check.conclusion });
    }

    return respond(404, { message: "Not Found" });
  }

  #mintToken(installationId: number, auth: string, body: Record<string, unknown> | null): Response {
    const jwt = auth.replace(/^Bearer /, "");
    const parts = jwt.split(".");
    if (parts.length !== 3) return respond(401, { message: "A JSON web token could not be decoded" });
    const [header, payload, signature] = parts as [string, string, string];
    const valid = verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), this.#publicKey, Buffer.from(signature, "base64url"));
    if (!valid) return respond(401, { message: "A JSON web token could not be decoded" });
    const head = b64urlJson(header);
    const claims = b64urlJson(payload);
    const now = this.nowSeconds();
    if (head.alg !== "RS256") return respond(401, { message: "JWT alg must be RS256" });
    if (claims.iss !== this.issuer) return respond(401, { message: "'Issuer' claim ('iss') must be an Integer or a client ID" });
    if (typeof claims.iat !== "number" || typeof claims.exp !== "number" || claims.iat > now + 60 || claims.exp <= now || claims.exp - claims.iat > 600) {
      return respond(401, { message: "'Expiration time' claim ('exp') is too far in the future" });
    }
    if (!this.installations.has(installationId)) return respond(404, { message: "Not Found" });
    const repositories = Array.isArray(body?.repositories) ? (body.repositories as string[]) : [];
    for (const name of repositories) {
      const match = Object.entries(this.repos).find(([fullName, repo]) => fullName.split("/")[1]?.toLowerCase() === name.toLowerCase() && repo.installationId === installationId);
      if (match === undefined) {
        return respond(422, { message: "There is at least one repository that does not exist or is not accessible to the parent installation." });
      }
    }
    const permissions = (body?.permissions ?? {}) as Record<string, Permission>;
    const token = `ghs_fake${String(this.#nextToken++).padStart(32, "0")}`;
    this.tokens.set(token, { installationId, repositories: new Set(repositories.map((name) => name.toLowerCase())), permissions });
    return respond(201, {
      token,
      expires_at: new Date((now + 3600) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      permissions,
      repository_selection: "selected",
      repositories: repositories.map((name) => ({ name })),
    });
  }
}
