import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { claimsEligible, compareLab, firstFailingClaim, formatLabSummary, inventorySpec, labResultsName, loadCorpus, scoreDocs, type LabSummary } from "../../lab/generation-lab.js";
import { parseOpenApi, generateSurfaces } from "../../../test/helpers/compat.js";
import { groupingKind } from "../../../src/shape.js";

describe("generation lab docs grade", () => {
  it("finds the token guidance under the kit's own credential name", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const ir = parseOpenApi("examples/widget/openapi.yaml", text);
    const readme = generateSurfaces(ir, { sanitizeIds: true, specText: text }).files["README.md"]!;
    expect(readme).toContain("WIDGET_API_KEY");
    expect(scoreDocs(true, readme, ir).evidence).toContain("token via WIDGET_API_KEY");
  });
});

describe("generation lab inventory", () => {
  it("counts operations, schemas, and local refs on the widget spec", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const inv = inventorySpec(text);
    expect(inv.openapi_version).toMatch(/^3\./);
    expect(inv.operations).toBe(5);
    expect(inv.paths).toBeGreaterThan(0);
    expect(inv.schemas).toBeGreaterThan(0);
    expect(inv.remote_refs).toBe(0);
  });

  it("does not count security schemes as header or cookie parameters", () => {
    const inv = inventorySpec(`openapi: 3.0.3
info: { title: Auth Only, version: "1" }
components:
  securitySchemes:
    api_key:
      type: apiKey
      in: header
      name: X-API-Key
    session:
      type: apiKey
      in: cookie
      name: sid
paths:
  /ok:
    get:
      responses:
        "200": { description: ok }
`);
    expect(inv.header_params).toBe(0);
    expect(inv.cookie_params).toBe(0);
    expect(inv.auth_schemes).toEqual(["api_key:apiKey:header", "session:apiKey:cookie"]);
  });

  it("loads the corpus index without inventing entries", () => {
    const corpus = loadCorpus(process.cwd());
    expect(corpus.length).toBeGreaterThanOrEqual(70);
    expect(corpus.every((item) => item.id && item.name)).toBe(true);
    expect(corpus.some((item) => item.id === "stripe")).toBe(true);
    expect(corpus.some((item) => item.id === "digitalocean-split")).toBe(true);
  });
});

describe("generation fixtures", () => {
  it("generates valid Python for duplicated path parameters", () => {
    const file = resolve("experiments/generation/fixtures/dup-path-params.yaml");
    const ir = parseOpenApi(file, readFileSync(file, "utf8"));
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    expect(py.match(/project_gid/g)?.length).toBeGreaterThan(0);
    expect(py).not.toContain("project_gid: str, project_gid: str");
  });

  it("marks versioned-path fixtures as good grouping", () => {
    const file = resolve("experiments/generation/fixtures/versioned-paths.yaml");
    const ir = parseOpenApi(file, readFileSync(file, "utf8"));
    expect(groupingKind(ir)).toBe("good");
  });

  it("compares lab totals without inventing APIs", () => {
    const empty = {
      version: "generation-lab-0.3",
      benchmark_version: "2026-08-20",
      started: "",
      finished: "",
      apis: [],
      totals: { parsed: 96, ts_compile: 96, mcp_usable: 96, grouping_good: 10 },
      rates: {},
    } as unknown as LabSummary;
    const next: LabSummary = {
      ...empty,
      version: "generation-lab-0.4",
      totals: { parsed: 96, ts_compile: 96, mcp_usable: 96, grouping_good: 80 },
    };
    const delta = compareLab(empty, next);
    expect(delta.totals.grouping_good).toEqual({ before: 10, after: 80 });
    expect(delta.from).toBe("generation-lab-0.3");
  });

  it("names the first failing claim and keeps later ones", () => {
    expect(firstFailingClaim()).toBeUndefined();
    expect(firstFailingClaim([{ id: "1", ok: true, detail: "ok" }])).toBeUndefined();
    expect(firstFailingClaim([
      { id: "1", ok: true, detail: "ok" },
      { id: "2", ok: false, detail: "CLI JSON did not match" },
      { id: "3", ok: false, detail: "execute mismatch" },
    ])).toEqual({ id: "2", detail: "CLI JSON did not match" });
  });

  it("treats 31 to 100 operations as a separate claims band, not as the easy set", () => {
    expect(claimsEligible(30)).toBe(true);
    expect(claimsEligible(31)).toBe(false);
    expect(claimsEligible(31, 100)).toBe(true);
    expect(claimsEligible(100, 100)).toBe(true);
    expect(claimsEligible(101, 100)).toBe(false);
    expect(claimsEligible(0, 100)).toBe(false);
  });

  it("prints M3C from claims_ok over claims_sampled", () => {
    const summary = {
      version: "generation-lab-0.6",
      benchmark_version: "2026-08-21",
      started: "",
      finished: "",
      apis: [],
      totals: { apis: 24, parsed: 24, generated: 24, ts_compile: 24, py_compile: 24, ts_usable: 24, py_usable: 24, cli_usable: 24, mcp_usable: 24, docs_usable: 24, skills_usable: 24, grouping_good: 20, grouping_dump: 2, grouping_version: 2, parser_good: 20, runtime: 8, claims_ok: 8, claims_sampled: 24 },
      rates: { parse: 100, generate: 100, ts_compile: 100, ts_usable: 100, py_compile: 100, py_usable: 100 },
    } as unknown as LabSummary;
    expect(formatLabSummary(summary)).toContain("M3C claims: 8/24");
  });

  it("does not clobber the scored corpus when a full run parses fewer APIs", () => {
    expect(labResultsName(true, 96, 61)).toBe("results.degraded.json");
    expect(labResultsName(true, 96, 96)).toBe("results.json");
    expect(labResultsName(false, 96, 10)).toBe("results.partial.json");
  });

  it("parses the vendored n8n $ref tree and compiles TypeScript", () => {
    const entry = loadCorpus(process.cwd()).find((item) => item.id === "n8n");
    expect(entry?.file).toBe("experiments/generation/fixtures/n8n/openapi.yml");
    const file = resolve(entry!.file!);
    const ir = parseOpenApi(file, readFileSync(file, "utf8"), entry?.overlay);
    expect(ir.source.operationCount).toBeGreaterThan(50);
    expect(ir.name).toMatch(/n8n/i);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    expect(files["sdk.ts"]).toContain("export class");
    expect(files["sdk.py"]).toContain("class ");
  });

  it("parses Mailchimp Root and Ping after overlay remaps remote $refs", () => {
    const entry = loadCorpus(process.cwd()).find((item) => item.id === "mailchimp");
    expect(entry?.file).toBe("experiments/generation/fixtures/mailchimp/swagger.json");
    expect(entry?.overlay?.refs?.["https://us22.api.mailchimp.com/schema/3.0/"]).toBe("./schema/");
    const file = resolve(entry!.file!);
    const ir = parseOpenApi(file, readFileSync(file, "utf8"), entry?.overlay);
    expect(ir.source.operationCount).toBeGreaterThanOrEqual(2);
    expect(ir.resources.flatMap((resource) => resource.operations).map((op) => op.id).sort()).toEqual([
      "getPing",
      "getRoot",
    ]);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    expect(files["sdk.ts"]).toContain("getPing");
    expect(files["sdk.py"]).toContain("getPing");
  });
});
