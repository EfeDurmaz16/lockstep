// Absence of traffic is not a contradiction. A route nobody recorded stays in
// the draft unless the API refused it, or two sources disagree and the wire
// sides with one of them by a one-letter difference.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { recoverFrom } from "../src/recover/command.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-near-miss-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function sdk(name: string, routes: string[]): string {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  const methods = routes.map((route, index) => {
    const [verb, path] = route.split(" ");
    return `  call${index}() {\n    return this.request("${verb}", "${path}");\n  }`;
  });
  writeFileSync(join(dir, "sdk.ts"), `export class Client {\n  request(method: string, path: string) {\n    return fetch(path, { method });\n  }\n${methods.join("\n")}\n}\n`);
  return dir;
}

function har(name: string, calls: Array<[string, string, number]>): string {
  const file = join(scratch, `${name}.har`);
  const entries = calls.map(([method, path, status]) => ({
    startedDateTime: "2026-11-17T00:00:00.000Z",
    time: 1,
    request: { method, url: `https://api.acme.test${path}`, httpVersion: "HTTP/1.1", cookies: [], headers: [], queryString: [], headersSize: -1, bodySize: 0 },
    response: { status, statusText: "", httpVersion: "HTTP/1.1", cookies: [], headers: [{ name: "content-type", value: "application/json" }], content: { size: 2, mimeType: "application/json", text: status < 400 ? "{\"data\":[]}" : "{\"error\":\"nope\"}" }, redirectURL: "", headersSize: -1, bodySize: 2 },
    cache: {},
    timings: { send: 0, wait: 1, receive: 0 },
  }));
  writeFileSync(file, JSON.stringify({ log: { version: "1.2", creator: { name: "t", version: "0" }, entries } }));
  return file;
}

const paths = (report: Awaited<ReturnType<typeof recoverFrom>>): string[] => Object.keys((report.document as { paths: Record<string, unknown> }).paths).sort();

describe("recover: near-miss routes", () => {
  it("keeps /v1/user beside /v1/users, and logs and carts, when one SDK names them all", async () => {
    const dir = sdk("one", ["GET /v1/user", "GET /v1/users", "GET /v1/jobs", "GET /v1/logs", "GET /v1/cards", "GET /v1/carts"]);
    const traffic = har("thin", [["GET", "/v1/users", 200], ["GET", "/v1/jobs", 200], ["GET", "/v1/cards", 200]]);
    const report = await recoverFrom({ sdks: [`ts=${dir}`], har: [traffic], postman: [], docs: [] });
    expect(paths(report)).toEqual(["/v1/cards", "/v1/carts", "/v1/jobs", "/v1/logs", "/v1/user", "/v1/users"]);
    expect(report.summary.excluded).toBe(0);
    expect(report.review.filter((item) => item.severity === "high")).toEqual([]);
  });

  it("still leaves out a typo when another source names the route the API answered", async () => {
    const typo = sdk("python", ["POST /v1/shipment", "GET /v1/orders"]);
    const right = sdk("node", ["POST /v1/shipments", "GET /v1/orders"]);
    const traffic = har("ship", [["POST", "/v1/shipments", 201], ["GET", "/v1/orders", 200]]);
    const report = await recoverFrom({ sdks: [`python=${typo}`, `node=${right}`], har: [traffic], postman: [], docs: [] });
    expect(paths(report)).toEqual(["/v1/orders", "/v1/shipments"]);
    expect(report.review[0]).toMatchObject({ kind: "path-mismatch", severity: "high" });
  });

  it("leaves out a route the API answered only with 404 next to one it answered", async () => {
    const dir = sdk("refused", ["GET /v1/invoice", "GET /v1/invoices"]);
    const traffic = har("refused", [["GET", "/v1/invoice", 404], ["GET", "/v1/invoices", 200]]);
    const report = await recoverFrom({ sdks: [`ts=${dir}`], har: [traffic], postman: [], docs: [] });
    expect(paths(report)).toEqual(["/v1/invoices"]);
    expect(report.summary.excluded).toBe(1);
  });

  it("keeps a route two edits away from the answered one and only asks about it", async () => {
    const typo = sdk("far", ["GET /v1/logs"]);
    const right = sdk("near", ["GET /v1/jobs"]);
    const traffic = har("far", [["GET", "/v1/jobs", 200]]);
    const report = await recoverFrom({ sdks: [`a=${typo}`, `b=${right}`], har: [traffic], postman: [], docs: [] });
    expect(paths(report)).toEqual(["/v1/jobs", "/v1/logs"]);
    expect(report.review.find((item) => item.kind === "path-mismatch")).toMatchObject({ severity: "medium" });
  });
});
