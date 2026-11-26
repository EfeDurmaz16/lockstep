// Published clients as engine subjects: a client class file loaded by adapterSubject (the way audit
// loads one) on a wirekit worker, making real calls over a real socket to a recording server, and
// judged by judgeCall as audit judges them.
// Toolchain test: the Python clients need uv.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { adapterSubject, classClientRef, type ClassClient } from "../src/subjects/adapter.js";
import type { KitSubject, SubjectCall } from "../src/subjects/types.js";
import type { Script } from "../src/wirekit/script.js";
import { judgedInvoke } from "./helpers/judged-call.js";
import { sessionDouble, type SessionDouble } from "./support/session-double.js";

const uv = spawnSync("which", ["uv"], { encoding: "utf8" }).status === 0;
if (!uv) console.warn("published-request: no uv on PATH, the Python clients are not run");

const SPEC = `openapi: 3.0.3
info:
  title: Anime
  version: "4"
servers:
  - url: http://127.0.0.1
paths:
  /v4/anime/{id}:
    get:
      operationId: getAnime
      tags: [anime]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: integer }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
`;

const GET_ANIME = "GET /v4/anime/{id}";
const scratch = mkdtempSync(join(tmpdir(), "published-request-"));
writeFileSync(join(scratch, "openapi.yaml"), SPEC);
const contract = openContract(join(scratch, "openapi.yaml"));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(scratch, "cache") });

/** The API: v4 answers, the discontinued v3 path is gone. */
const answers: Script = {
  steps: [
    { match: { method: "GET", path: "/v4/anime/1" }, respond: [{ status: 200, body: { json: { data: { mal_id: 1, title: "Cowboy Bebop" } } } }] },
    { match: { method: "GET", path: "/v3/anime/1" }, respond: [{ status: 410, body: { json: { error: "v3 discontinued" } } }] },
  ],
};
const getAnime = (callId: string): SubjectCall => ({ callId, operationKey: GET_ANIME, input: { path: { id: 1 }, query: {}, headers: {}, cookies: {} }, mode: "call", script: answers });

const sessions: SessionDouble[] = [];
const subjects: KitSubject[] = [];
afterAll(async () => {
  for (const subject of subjects) await subject.close();
  for (const session of sessions) await session.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** A published Python client class `JikanPublished` in `path`, loaded as audit loads it. */
async function load(id: string, path: string, options: { pythonPath?: string[]; credential?: string } = {}): Promise<{ subject: KitSubject; session: SessionDouble }> {
  const client: ClassClient = { id, language: "py", path, className: "JikanPublished", ...(options.pythonPath ? { pythonPath: options.pythonPath } : {}) };
  const session = await sessionDouble(id);
  sessions.push(session);
  const subject = await adapterSubject(classClientRef(client, contract, scratch), {
    contract, session, runtime, scratch, goCacheDir: join(scratch, "go"), ...(options.credential !== undefined ? { credential: options.credential } : {}),
  });
  subjects.push(subject);
  return { subject, session };
}

function writeClient(dir: string, source: string, name = "python.py"): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

const V3_CLIENT = `
import urllib.error
import urllib.request

class JikanPublished:
    def __init__(self, base_url: str, token=None):
        self.base_url = base_url.rstrip("/")

    def getAnime(self, id):
        try:
            urllib.request.urlopen(self.base_url + "/v3/anime/" + str(id))
        except urllib.error.HTTPError as error:
            raise RuntimeError(f"GET /v3/anime/{id} failed: {error.code}") from error
`;

describe.skipIf(!uv)("published request evidence", () => {
  it("loads a Python client that is not named sdk.py and blames it for the path it sent", async () => {
    const { subject } = await load("jikanpy", writeClient(mkdtempSync(join(scratch, "v3-")), V3_CLIENT));
    expect(subject.loadFailure()).toBeUndefined();
    const { result, judged, findings } = await judgedInvoke(contract, subject, getAnime("v3"), undefined, "audit");
    // The wire holds the path the client sent and the answer the API gave it.
    expect(result.records.map((row) => [row.exchange.request.path, row.exchange.response?.status])).toEqual([["/v3/anime/1", 410]]);
    expect(result.outcome).toMatchObject({ kind: "error", error: { message: expect.stringContaining("GET /v3/anime/1 failed: 410") } });
    // The wrong path, and the 410 the API answered it with, which the client raised as a plain RuntimeError.
    expect(findings).toEqual(["LS-REQ-ROUTE sdk:jikanpy sdk", "LS-DEC-ERROR-STATUS-LOST sdk:jikanpy sdk"]);
    expect(judged.proven).toBe(false);
    const route = judged.findings[0]!;
    expect(route.severity).toBe("high");
    expect(route.evidence.some((row) => row.class === "executed-wire" && row.exchange === result.records[0]!.exchange.seq)).toBe(true);
  }, 60_000);

  it("returns what a published Python client's model_dump gives", async () => {
    const { subject } = await load("pydantic", writeClient(mkdtempSync(join(scratch, "pydantic-")), `
class User:
    def model_dump(self):
        return {"title": "Cowboy Bebop"}

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
    def getAnime(self, id):
        import urllib.request
        urllib.request.urlopen(self.base_url + "/v4/anime/" + str(id))
        return User()
`));
    const { result } = await judgedInvoke(contract, subject, getAnime("dump"), undefined, "audit");
    expect(result.outcome).toEqual({ kind: "value", value: { title: "Cowboy Bebop" } });
    expect(result.records.map((row) => row.exchange.response?.status)).toEqual([200]);
  }, 60_000);

  it("runs a published Python client without the ambient credentials and package paths of this process", async () => {
    const path = writeClient(mkdtempSync(join(scratch, "isolated-")), `
import os, sys

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.token = token
    def getAnime(self, id):
        return {
            "client_token": self.token,
            "ambient_lockstep": os.environ.get("LOCKSTEP_TOKEN"),
            "ambient_whop": os.environ.get("WHOP_API_KEY"),
            "ambient_other": os.environ.get("LOCKSTEP_UNRELATED_SECRET"),
            "python_path": os.environ.get("PYTHONPATH"),
            "no_user_site": os.environ.get("PYTHONNOUSERSITE"),
            "sys_path": sys.path,
        }
`);
    const names = ["LOCKSTEP_TOKEN", "WHOP_API_KEY", "LOCKSTEP_UNRELATED_SECRET", "PYTHONPATH"] as const;
    const previous = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) process.env[name] = name === "PYTHONPATH" ? "/ambient/unpinned" : "ambient-test-only";
    try {
      const { subject } = await load("isolated", path, { credential: "explicit-test-token" });
      const got = await subject.invoke(getAnime("isolated"));
      expect(got.kind).toBe("ran");
      if (got.kind !== "ran") return;
      expect(got.outcome).toMatchObject({
        kind: "value",
        value: { client_token: "explicit-test-token", ambient_lockstep: null, ambient_whop: null, ambient_other: null, python_path: "", no_user_site: "1" },
      });
      const sysPath = got.outcome.kind === "value" ? (got.outcome.value as { sys_path: string[] }).sys_path : [];
      expect(sysPath).not.toContain("/ambient/unpinned");
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }, 60_000);

  it("records the wire traffic of a published client that sends through its own dependency root", async () => {
    const artifact = mkdtempSync(join(scratch, "deps-"));
    writeFileSync(join(artifact, "httpx.py"), `
import http.client, json, urllib.parse

class Request:
    def __init__(self, method, url):
        self.method = method
        self.url = url

class Response:
    def __init__(self, status, text):
        self.status_code = status
        self.text = text
    def json(self):
        return json.loads(self.text)

class Client:
    def send(self, request, **kwargs):
        parts = urllib.parse.urlsplit(request.url)
        conn = http.client.HTTPConnection(parts.hostname, parts.port)
        conn.request(request.method, parts.path, headers={"user-agent": "stub-httpx"})
        raw = conn.getresponse()
        payload = raw.read().decode()
        conn.close()
        return Response(raw.status, payload)
`);
    const path = writeClient(artifact, `
import httpx

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
    def getAnime(self, id):
        return httpx.Client().send(httpx.Request("GET", self.base_url + "/v4/anime/" + str(id))).json()
`);
    const { subject } = await load("stub-httpx", path, { pythonPath: [artifact] });
    const { result } = await judgedInvoke(contract, subject, getAnime("deps"), undefined, "audit");
    expect(result.outcome).toEqual({ kind: "value", value: { data: { mal_id: 1, title: "Cowboy Bebop" } } });
    expect(result.records.map((row) => [row.exchange.request.method, row.exchange.request.path, row.exchange.response?.status])).toEqual([["GET", "/v4/anime/1", 200]]);
    expect(existsSync(join(artifact, "__pycache__"))).toBe(false);
  }, 60_000);

  it("does not import a module beside the client file when the client names another dependency root", async () => {
    const root = mkdtempSync(join(scratch, "unattributed-"));
    const artifact = join(root, "python-env");
    mkdirSync(artifact);
    const adapters = join(root, "adapters");
    mkdirSync(adapters);
    writeFileSync(join(adapters, "sibling.py"), "VALUE = {'title': 'unattributed'}\n");
    const path = writeClient(adapters, `
from sibling import VALUE

class JikanPublished:
    def __init__(self, base_url, token=None):
        pass
    def getAnime(self, id):
        return VALUE
`);
    const { subject } = await load("unattributed", path, { pythonPath: [artifact] });
    expect(subject.loadFailure()).toMatchObject({ reason: "load-failed", detail: expect.stringMatching(/No module named 'sibling'/) });
  }, 60_000);

  it("does not import modules from the shared temp directory", async () => {
    const root = mkdtempSync(join(scratch, "shadow-"));
    const artifact = join(root, "python-env");
    mkdirSync(artifact);
    const moduleName = `lockstep_unattributed_shadow_${process.pid}_${Date.now()}`;
    const shadow = join(tmpdir(), `${moduleName}.py`);
    writeFileSync(shadow, "VALUE = {'title': 'unattributed temp'}\n");
    const path = writeClient(root, `
from ${moduleName} import VALUE

class JikanPublished:
    def __init__(self, base_url, token=None):
        pass
    def getAnime(self, id):
        return VALUE
`);
    try {
      const { subject } = await load("shadow", path, { pythonPath: [artifact] });
      expect(subject.loadFailure()).toMatchObject({ reason: "load-failed", detail: expect.stringContaining(moduleName) });
    } finally {
      unlinkSync(shadow);
    }
  }, 60_000);

  it("hands a Python client None, never an empty token", async () => {
    const path = writeClient(mkdtempSync(join(scratch, "token-")), `
import json, urllib.request

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
        self.token = token

    def getAnime(self, id):
        request = urllib.request.Request(self.base_url + "/v4/anime/" + str(id))
        if self.token is not None:
            request.add_header("authorization", "Bearer " + self.token)
        with urllib.request.urlopen(request) as response:
            json.loads(response.read().decode())
        return {"token": self.token}
`);
    const anonymous = await load("anonymous", path, { credential: "" });
    const authenticated = await load("authenticated", path, { credential: "live-token" });
    const none = await anonymous.subject.invoke(getAnime("anonymous"));
    const some = await authenticated.subject.invoke(getAnime("authenticated"));
    expect(none).toMatchObject({ kind: "ran", outcome: { kind: "value", value: { token: null } } });
    expect(some).toMatchObject({ kind: "ran", outcome: { kind: "value", value: { token: "live-token" } } });
    expect(none.kind === "ran" && none.records[0]!.exchange.request.headers.some(([name]) => name === "authorization")).toBe(false);
  }, 60_000);

  it("fails when the published client never sent a request", async () => {
    const { subject, session } = await load("broken", writeClient(mkdtempSync(join(scratch, "broken-")), `
class JikanPublished:
    def __init__(self, base_url, token=None):
        pass
    def getAnime(self, id):
        return {} | None
`));
    const { result, judged, findings } = await judgedInvoke(contract, subject, getAnime("broken"), undefined, "audit");
    expect(result.records).toEqual([]);
    expect(session.records()).toEqual([]);
    expect(result.outcome).toMatchObject({ kind: "error", error: { message: expect.stringContaining("unsupported operand type(s) for |") } });
    expect(findings).toEqual(["LS-REQ-NOT-SENT sdk:broken sdk"]);
    expect(judged.proven).toBe(false);
  }, 60_000);
});
