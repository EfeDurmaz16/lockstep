import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { runImport } from "../src/recover/command.js";
import { readHar } from "../src/recover/har.js";
import { readPostman } from "../src/recover/postman.js";

const F = resolve("test/fixtures/recover");
const HAR = join(F, "notes-chrome.har");
const POSTMAN = join(F, "notes.postman_collection.json");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-import-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Doc = { paths: Record<string, Record<string, Record<string, unknown>>>; components: { schemas: Record<string, Record<string, unknown>>; securitySchemes?: Record<string, Record<string, unknown>> }; servers: Array<{ url: string }>; security?: unknown[] };

async function imported(format: "har" | "postman", file: string): Promise<{ doc: Doc; text: string }> {
  const result = await runImport({ format, file, force: false });
  expect(result.exitCode).toBe(0);
  return { doc: JSON.parse(result.stdout) as Doc, text: result.stdout };
}

function operations(doc: Doc): string[] {
  return Object.entries(doc.paths).flatMap(([path, item]) => Object.entries(item).map(([verb, op]) => `${verb.toUpperCase()} ${path} ${String(op.operationId)}`));
}

function param(doc: Doc, path: string, verb: string, name: string): Record<string, unknown> | undefined {
  return (doc.paths[path]![verb]!.parameters as Array<Record<string, unknown>>).find((entry) => entry.name === name);
}

describe("import har: a Chrome DevTools export", async () => {
  const { doc, text } = await imported("har", HAR);

  it("skips page assets, preflights, pings, incomplete requests and other hosts", () => {
    const read = readHar(JSON.parse(readFileSync(HAR, "utf8")), "har:notes");
    expect(read.skipped).toEqual({ document: 1, script: 1, preflight: 1, ping: 1, incomplete: 1 });
    expect(doc.servers).toEqual([{ url: "https://api.notes.test" }]);
    expect(operations(doc).every((line) => !line.includes("flags"))).toBe(true);
  });

  it("templates the uuid paths and names operations by verb and resource", () => {
    expect(operations(doc)).toEqual([
      "POST /v1/login createLogin",
      "GET /v1/notes listNotes",
      "POST /v1/notes createNote",
      "GET /v1/notes/{id} getNote",
      "PATCH /v1/notes/{id} updateNote",
      "DELETE /v1/notes/{id} deleteNote",
      "POST /v1/notes/{id}/attachments createAttachment",
    ]);
  });

  it("reads base64 bodies, repeated query keys and the shared Note entity", () => {
    expect(param(doc, "/v1/notes", "get", "tag")).toMatchObject({ in: "query", schema: { type: "array", items: { type: "string" } }, style: "form", explode: true });
    expect(param(doc, "/v1/notes", "get", "limit")!.schema).toEqual({ type: "integer" });
    expect(doc.paths["/v1/notes/{id}"]!.get!.responses).toMatchObject({ "200": { content: { "application/json": { schema: { $ref: "#/components/schemas/Note" } } } } });
    const note = doc.components.schemas.Note!.properties as Record<string, Record<string, unknown>>;
    expect(note.body!.type).toEqual(["string", "null"]);
    expect(note.updated_at).toMatchObject({ type: ["string", "null"], format: "date-time" });
    expect(note.status!.enum).toEqual(["draft", "published"]);
    expect(note.author!.type).toBe("object");
  });

  it("types a rejected request's error without letting it shape the request body", () => {
    expect(Object.keys(doc.paths["/v1/notes"]!.post!.responses as object)).toEqual(["201", "422"]);
    const body = doc.components.schemas.CreateNoteRequest!;
    expect(body.required).toEqual(["title"]);
    expect(Object.keys(body.properties as object).sort()).toEqual(["body", "tags", "title"]);
  });

  it("reads multipart file parts as binary and login as a public form call", () => {
    expect((doc.components.schemas.CreateAttachmentRequest!.properties as Record<string, unknown>).file).toMatchObject({ type: "string", format: "binary" });
    expect(Object.keys((doc.paths["/v1/notes/{id}/attachments"]!.post!.requestBody as { content: object }).content)).toEqual(["multipart/form-data"]);
    expect(doc.paths["/v1/login"]!.post!.security).toEqual([]);
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys((doc.paths["/v1/login"]!.post!.requestBody as { content: object }).content)).toEqual(["application/x-www-form-urlencoded"]);
  });

  it("writes no credential the recording carried", () => {
    for (const secret of ["notes_fixture_token_2f9c71", "fixture-session-7d1e44", "correct-horse-battery"]) expect(text).not.toContain(secret);
  });

  it("parses as the compiler's IR", () => {
    const file = join(scratch, "har.json");
    writeFileSync(file, text);
    const ir = parseOpenApi(file, text);
    expect(ir.resources.flatMap((resource) => resource.operations)).toHaveLength(7);
    expect(ir.omitted ?? []).toEqual([]);
  });
});

describe("import postman: a v2.1 collection with folders, variables and inherited auth", async () => {
  const { doc, text } = await imported("postman", POSTMAN);

  it("resolves {{baseUrl}} with its path, :id variables and whole-segment {{var}} holes", () => {
    expect(doc.servers).toEqual([{ url: "https://api.notes.test" }]);
    expect(operations(doc)).toEqual([
      "POST /v1/login logIn",
      "GET /v1/notes listNotes",
      "POST /v1/notes createNote",
      "GET /v1/notes/{noteId} getNote",
      "DELETE /v1/notes/{noteId} deleteNote",
      "POST /v1/notes/{noteId}/attachments uploadAttachment",
      "GET /v1/search search",
    ]);
    expect(doc.paths["/v1/notes/{noteId}"]!.get!.summary).toBe("Get a note");
    expect(doc.paths["/v1/notes/{noteId}"]!.get!.description).toBe("Fetch one note by id.");
  });

  it("keeps the saved request's query parameters, disabled ones included, as optional", () => {
    expect(param(doc, "/v1/notes", "get", "cursor")).toMatchObject({ required: false });
    expect(param(doc, "/v1/notes", "get", "tag")).toMatchObject({ required: false });
    expect(param(doc, "/v1/notes", "get", "limit")!.schema).toEqual({ type: "integer" });
  });

  it("types responses from saved examples, error examples included", () => {
    expect(Object.keys(doc.paths["/v1/notes/{noteId}"]!.get!.responses as object)).toEqual(["200", "404"]);
    expect((doc.components.schemas.Note!.properties as Record<string, unknown>).pinned).toMatchObject({ type: "boolean" });
  });

  it("substitutes {{var}} inside and outside JSON strings", () => {
    const body = doc.components.schemas.CreateNoteRequest!.properties as Record<string, Record<string, unknown>>;
    expect(body.title!.type).toBe("string");
    expect(body.pinned!.type).toBe("boolean");
    expect(body.tags!.type).toBe("array");
  });

  it("reads collection bearer auth, a noauth folder and a request apikey block", () => {
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.paths["/v1/login"]!.post!.security).toEqual([]);
    expect(doc.paths["/v1/search"]!.get!.security).toEqual([{ xSearchKey: [] }]);
    expect(doc.components.securitySchemes!.xSearchKey).toMatchObject({ type: "apiKey", in: "header", name: "X-Search-Key" });
  });

  it("reads formdata file parts and drops disabled fields", () => {
    const upload = doc.components.schemas.UploadAttachmentRequest!.properties as Record<string, unknown>;
    expect(Object.keys(upload)).toEqual(["file", "caption"]);
    expect(upload.file).toMatchObject({ type: "string", format: "binary" });
  });

  it("writes none of the collection's variable secrets", () => {
    for (const secret of ["postman_fixture_secret_9a8b7c", "correct-horse-battery", "search_fixture_key_5d6e"]) expect(text).not.toContain(secret);
  });

  it("refuses a file that is not a collection", () => {
    expect(() => readPostman({ log: { entries: [] } }, "postman:x")).toThrow(/not a Postman collection/);
    expect(() => readPostman({ info: { schema: "https://schema.getpostman.com/json/collection/v1.0.0/collection.json" }, item: [] }, "postman:x")).toThrow(/v2.1/);
  });
});

describe("import: output safety", () => {
  it("refuses to overwrite a spec it did not write, and overwrites its own", async () => {
    const out = join(scratch, "openapi.json");
    writeFileSync(out, JSON.stringify({ openapi: "3.1.0", info: { title: "Hand written", version: "1" }, paths: {} }));
    const refused = await runImport({ format: "har", file: HAR, out, force: false });
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("was not written by lockstep recover");
    expect(JSON.parse(readFileSync(out, "utf8")).info.title).toBe("Hand written");
    expect((await runImport({ format: "har", file: HAR, out, force: true })).exitCode).toBe(0);
    expect((await runImport({ format: "har", file: HAR, out, force: false })).exitCode).toBe(0);
  });

  it("names an unknown format and a non-HAR file", async () => {
    expect((await runImport({ format: "curl", file: HAR, force: false })).stderr).toContain("unknown format curl");
    const notHar = join(scratch, "x.json");
    writeFileSync(notHar, "{}");
    expect((await runImport({ format: "har", file: notHar, force: false })).stderr).toContain("not a HAR file");
  });
});
