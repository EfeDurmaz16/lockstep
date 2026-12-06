import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { programFactsOf, readSdk, requestsReachedBy, sendsOfFunction } from "../src/read/index.js";
import type { FnIR, ProgramFacts } from "../src/read/facts.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-program-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

function fn(facts: ProgramFacts, name: string): FnIR {
  const found = facts.fns.find((entry) => entry.name === name);
  if (!found) throw new Error(`no function ${name} in ${facts.fns.map((entry) => entry.name).join(", ")}`);
  return found;
}

const TS = {
  // Synthetic: a tool handler that calls a public client method, and one that sends a request of its own.
  "server.ts": [
    "// Synthetic.",
    "export async function getNote(id: string) {",
    '  return fetch(`https://api.example.test/v1/notes/${id}`);',
    "}",
    "export async function showNote(args: { id: string }) {",
    "  return getNote(args.id);",
    "}",
    "export async function deleteNote(args: { id: string }) {",
    '  return fetch(`https://api.example.test/v1/notes/${args.id}`, { method: "DELETE" });',
    "}",
    "",
  ].join("\n"),
};

const PY = {
  "server.py": [
    "# Synthetic.",
    "import requests",
    "",
    "def list_notes():",
    '    return requests.get("https://api.example.test/v1/notes")',
    "",
    "def list_tool():",
    "    return list_notes()",
    "",
  ].join("\n"),
};

describe("programFactsOf", () => {
  it("returns one program per syntax frontend with the files it listed", async () => {
    const dir = folder({ ...TS, ...PY });
    const { facts, files } = await programFactsOf(dir);
    expect(facts.map((entry) => entry.language).sort()).toEqual(["python", "ts"]);
    expect(files.map((file) => file.rel).sort()).toEqual(["server.py", "server.ts"]);
    const ts = facts.find((entry) => entry.language === "ts")!;
    expect(ts.fns.map((entry) => entry.name)).toEqual(expect.arrayContaining(["getNote", "showNote", "deleteNote"]));
  });

  it("reads only the languages asked for", async () => {
    const dir = folder({ ...TS, ...PY });
    const { facts, files } = await programFactsOf(dir, { languages: ["python"] });
    expect(facts.map((entry) => entry.language)).toEqual(["python"]);
    expect(files.map((file) => file.rel)).toEqual(["server.py"]);
  });
});

describe("sendsOfFunction and requestsReachedBy", () => {
  it("TypeScript: a handler's own request, and one it reaches through a public method", async () => {
    const dir = folder(TS);
    const read = await readSdk(dir, { languages: ["ts"], legacy: "off" });
    const [ts] = (await programFactsOf(dir)).facts;
    const shapes = (list: ReadonlyArray<{ shape: string }>): string[] => list.map((fact) => fact.shape).sort();

    expect(shapes(sendsOfFunction(read, fn(ts!, "deleteNote")))).toEqual(["DELETE /v1/notes/{}"]);
    expect(shapes(sendsOfFunction(read, fn(ts!, "getNote")))).toEqual(["GET /v1/notes/{}"]);
    // sendsOf keeps the fact at getNote, nearest the sink; the handler that calls it emits none of its own.
    expect(sendsOfFunction(read, fn(ts!, "showNote"))).toEqual([]);

    const reached = requestsReachedBy(ts!);
    expect(shapes(reached(fn(ts!, "showNote").id))).toEqual(["GET /v1/notes/{}"]);
    expect(reached(fn(ts!, "showNote").id)[0]!.impl).toBe("showNote");
    expect(shapes(reached(fn(ts!, "deleteNote").id))).toEqual(["DELETE /v1/notes/{}"]);
    expect(reached("server.ts#nothing")).toEqual([]);
  });

  it("Python: the same split", async () => {
    const dir = folder(PY);
    const read = await readSdk(dir, { languages: ["python"], legacy: "off" });
    const [py] = (await programFactsOf(dir)).facts;
    expect(sendsOfFunction(read, fn(py!, "list_notes")).map((fact) => fact.shape)).toEqual(["GET /v1/notes"]);
    expect(requestsReachedBy(py!)(fn(py!, "list_tool").id).map((fact) => fact.shape)).toEqual(["GET /v1/notes"]);
  });
});
