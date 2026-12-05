import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { overlayFromUnknown, splitWaivedOmissions } from "../src/overlay.js";
import { loadProjectFile } from "../src/project.js";
import { loadAuditConfig } from "../src/audit.js";

const split = resolve("test/fixtures/split-tree/openapi.yaml");
const remap = resolve("test/fixtures/remote-remap/swagger.json");

describe("spec overlay", () => {
  it("loads overlay keys from lockstep.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-overlay-"));
    const path = join(dir, "lockstep.yaml");
    writeFileSync(
      path,
      [
        "name: Acme",
        "api:",
        "  spec: ./openapi.yaml",
        "overlay:",
        "  auth:",
        "    kind: apiKey",
        "    in: header",
        "    name: X-API-Key",
        "  servers:",
        "    - https://api.acme.test",
        "  operationIds:",
        "    POST /audit: runAudit",
        "  refs:",
        "    https://us22.example.test/schema/3.0/: ./schema/",
        "  waiveOmissions:",
        "    - GET /legacy-export",
        "",
      ].join("\n"),
    );
    const project = loadProjectFile(path);
    expect(project.overlay?.auth).toEqual({ kind: "apiKey", in: "header", name: "X-API-Key", scheme: undefined });
    expect(project.overlay?.servers).toEqual(["https://api.acme.test"]);
    expect(project.overlay?.operationIds?.["POST /audit"]).toBe("runAudit");
    expect(project.overlay?.refs?.["https://us22.example.test/schema/3.0/"]).toBe("./schema/");
    expect(project.overlay?.waiveOmissions).toEqual(["GET /legacy-export"]);
    const audit = loadAuditConfig(path);
    expect(audit.overlay?.servers).toEqual(["https://api.acme.test"]);
  });

  it("ignores an unknown auth kind", () => {
    expect(overlayFromUnknown({ auth: { kind: "oauth-dance" } })).toBeUndefined();
  });

  it("waives omissions by method and path, tolerant of method case and spacing", () => {
    const { waived, refused } = splitWaivedOmissions(
      [
        { method: "get", path: "/jobs", reason: "r1" },
        { method: "post", path: "/jobs", reason: "r2" },
        { method: "options", path: "/jobs", reason: "method not supported" },
        { path: "/broken", reason: "path item is not an object" },
      ],
      ["get   /jobs", "options /jobs", " /broken "],
    );
    expect(waived).toEqual([
      { method: "get", path: "/jobs", reason: "r1" },
      { method: "options", path: "/jobs", reason: "method not supported" },
      { path: "/broken", reason: "path item is not an object" },
    ]);
    expect(refused).toEqual([{ method: "post", path: "/jobs", reason: "r2" }]);
  });

  it("inlines n8n-class path $ref trees and applies overlay after bundle", () => {
    const ir = parseOpenApi(split, readFileSync(split, "utf8"), {
      auth: { kind: "apiKey", in: "header", name: "X-API-Key" },
      servers: ["https://api.split.test"],
      operationIds: { "POST /audit": "runAudit" },
    });
    expect(ir.source.operationCount).toBe(2);
    expect(ir.auth).toBe("apiKey");
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-API-Key" });
    expect(ir.baseUrl).toBe("https://api.split.test");
    const audit = ir.resources.flatMap((resource) => resource.operations).find((op) => op.path === "/audit");
    expect(audit?.id).toBe("runAudit");
    expect(audit?.method).toBe("post");
    expect(audit?.success.kind).toBe("object");
    if (audit?.success.kind !== "object") throw new Error("audit schema missing");
    expect(audit.success.required).toEqual(["ok"]);
    expect(audit.errorStatuses).toContain(401);
    const files = generateSurfaces(ir).files;
    // Native methods are named by the model (nested); the operation id the kit keeps is in its surface manifest.
    expect(files["surface-manifest.v2.json"]).toContain('"operationId": "runAudit"');
    // The scheme's header is kit data: the constants module the runtime reads (design-pr6 4.1).
    expect(files["sdk/core/constants.ts"]).toContain("x-api-key");
  });

  it("remaps Mailchimp-class remote $refs onto local files and leaves leftover remotes unresolved", () => {
    const ir = parseOpenApi(remap, readFileSync(remap, "utf8"), {
      refs: { "https://us22.example.test/schema/3.0/": "./schema/" },
      auth: { kind: "basic" },
      servers: ["https://us22.api.mailchimp.com"],
    });
    expect(ir.source.operationCount).toBe(1);
    expect(ir.auth).toBe("basic");
    expect(ir.baseUrl).toBe("https://us22.api.mailchimp.com");
    const ping = ir.resources.flatMap((resource) => resource.operations)[0];
    expect(ping?.id).toBe("getPing");
    expect(ping?.success.kind).toBe("object");
    if (ping?.success.kind !== "object") throw new Error("ping schema missing");
    expect(ping.success.properties.health_status?.kind).toBe("string");
    expect(ping.errorStatuses).toContain(500);
    const files = generateSurfaces(ir).files;
    // Native methods are named by the model (nested); the operation id the kit keeps is in its surface manifest.
    expect(files["surface-manifest.v2.json"]).toContain('"operationId": "getPing"');
    expect(ir.resources.some((resource) => resource.operations.some((op) => op.id === "getSecret"))).toBe(false);
  });

  it("does not fetch remote $ref URLs", async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ get: { operationId: "leaked", responses: { "200": { description: "no" } } } }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("need a TCP port");
    const url = `http://127.0.0.1:${address.port}/op.json`;
    const text = [
      "openapi: 3.0.3",
      "info: { title: Remote, version: \"1\" }",
      "paths:",
      "  /leaked:",
      `    $ref: ${url}`,
      "",
    ].join("\n");
    const ir = parseOpenApi("remote.yaml", text);
    server.close();
    expect(hits).toBe(0);
    expect(ir.source.operationCount).toBe(0);
  });

  it("refuses overlay refs that leave the spec directory", () => {
    const ir = parseOpenApi(split, readFileSync(split, "utf8"), {
      refs: { "./handlers/audit.yml": "../../package.json" },
    });
    const audit = ir.resources.flatMap((resource) => resource.operations).find((op) => op.path === "/audit");
    expect(audit).toBeUndefined();
    expect(ir.source.operationCount).toBe(1);
  });
});
