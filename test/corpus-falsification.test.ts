import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { editKit, engineCheck, kitFilesEnding } from "./helpers/engine-check.js";
import { parseOpenApi } from "./helpers/compat.js";
import { compare, runHttp, type Step } from "./helpers/legacy/harness.js";
import { startReferenceServer } from "../src/serve.js";

function loadSpec(name: string, path: string) {
  return parseOpenApi(name, readFileSync(resolve(path), "utf8"));
}

async function serve(body: unknown): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing test server port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

describe("corpus result falsification", () => {
  it("turns Widget red when a generated Python route is wrong", async () => {
    // check runs the package under src/widget/, so break the route wherever Python code carries it.
    let routed: string[] = [];
    const report = await engineCheck("examples/widget/openapi.yaml", {
      edit: (kit) => {
        routed = kitFilesEnding(kit, ".py").filter((path) => readFileSync(join(kit, path), "utf8").includes('f"/users'));
        for (const path of routed) editKit(kit, path, (text) => text.replaceAll('f"/users', 'f"/broken-users'));
      },
    });
    expect(routed).toContain("src/widget/resources/users.py");
    expect(report.ok).toBe(false);
    const python = report.gating.filter((finding) => finding.subject === "sdk:python");
    expect(python.map((finding) => finding.code)).toContain("LS-REQ-ROUTE");
    expect(report.gating.filter((finding) => finding.subject === "sdk:typescript")).toEqual([]);
  }, 180_000);

  it("turns Harbor red when the harness observes a client on the wrong path", async () => {
    const ir = loadSpec("harbor", "examples/harbor/openapi.yaml");
    const server = await startReferenceServer(ir);
    try {
      const steps: Step[] = [{ name: "list customers", operationId: "listCustomers", args: {} }];
      const http = await runHttp(ir, steps, { baseUrl: server.url, token: server.token });
      const oracle = http[0]!;
      const wrong = new URL(oracle.request!.url);
      wrong.pathname = "/wrong-customers";
      const observed = {
        ...oracle,
        surface: "ts" as const,
        request: { ...oracle.request!, url: wrong.toString() },
      };

      const report = compare(http, [observed], ir.schemas);
      expect(report.ok).toBe(false);
      expect(report.mismatches.some((row) => /path: expected/.test(row.cause))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("turns Customer red when live HTTP violates the response schema", async () => {
    const ir = loadSpec("customer", "examples/customer/openapi.yaml");
    const server = await serve([null]);
    try {
      const steps: Step[] = [{ name: "list things", operationId: "listThings", args: {} }];
      const http = await runHttp(ir, steps, server.url);
      const report = compare(http, [], ir.schemas);
      expect(report.ok).toBe(false);
      expect(report.mismatches.some((row) => /spec: \$\[0\]: expected object, observed null/.test(row.cause))).toBe(true);
    } finally {
      await server.close();
    }
  });
});
