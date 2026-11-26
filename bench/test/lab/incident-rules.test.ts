import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "../../../test/helpers/compat.js";
import { clientClassName } from "../../../src/legacy-emit/plan.js";
import { writeGenerated } from "../../../src/write.js";
import { startReferenceServer } from "../../../src/serve.js";
import {
  INCIDENT_CLASSES,
  INCIDENT_RULES,
  checkIncidentRule,
  measureMi,
  scoreIncidentKit,
  type GeneratedKit,
} from "../../lab/incident-rules.js";

const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{ id: string }>;

function poison(kit: GeneratedKit, overlay: Partial<GeneratedKit>): GeneratedKit {
  return { ...kit, ...overlay };
}

describe("incident classification", () => {
  it("accounts for every incident exactly once", () => {
    expect(INCIDENT_CLASSES).toHaveLength(incidents.length);
    expect(new Set(INCIDENT_CLASSES.map((row) => row.id)).size).toBe(incidents.length);
    expect(INCIDENT_CLASSES.every((row) => incidents.some((item) => item.id === row.id))).toBe(true);
  });

  it("puts every codegen incident on exactly one rule and leaves the rest out", () => {
    const codegen = INCIDENT_CLASSES.filter((row) => row.klass === "codegen");
    expect(codegen.every((row) => row.rule && INCIDENT_RULES.some((rule) => rule.id === row.rule && rule.incidents.includes(row.id)))).toBe(true);
    const cited = INCIDENT_RULES.flatMap((rule) => rule.incidents);
    expect(new Set(cited).size).toBe(cited.length);
    expect(cited.every((id) => codegen.some((row) => row.id === id))).toBe(true);
    expect(INCIDENT_CLASSES.filter((row) => row.klass === "not_codegen").every((row) => !row.rule)).toBe(true);
  });
});

describe("incident rules on generated output", () => {
  const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
  const { kit, verdicts } = scoreIncidentKit(ir);

  it("fails a poisoned snippet for each rule", () => {
    const bad: Record<string, GeneratedKit> = {
      "IR-01": poison(kit, { ts: kit.ts.replace(/retry-after/gi, "x-ignore").replace(/Retry-After/g, "X-Ignore") }),
      "IR-02": poison(kit, { ts: `${kit.ts}\nconst after = last_id;\n` }),
      "IR-03": poison(kit, { py: `${kit.py}\nclass Color(Enum):\n    Red = "red",\n` }),
      "IR-04": poison(kit, { ts: `${kit.ts}\n// first-match Multiple matches\n` }),
      "IR-05": poison(kit, { py: kit.py.replace("json.dumps(body)", "model_dump(exclude_unset=True)") }),
      "IR-06": poison(kit, { py: `${kit.py}\nraise ApiAttributeError(from_dict())\n` }),
      "IR-07": poison(kit, { ts: `${kit.ts}\nJSON.stringify(new Set(items))\n` }),
      "IR-08": poison(kit, { ts: kit.ts.replace(/\|\s*null/g, "") + "\nupdate(data: never)\n" }),
      "IR-09": poison(kit, { mcp: kit.mcp.replace(/"path":/g, '"route":') }),
      "IR-10": poison(kit, { py: `${kit.py}\nPoolManager(ca_cert_data=1)\n` }),
    };
    for (const rule of INCIDENT_RULES) {
      const poisoned = bad[rule.id];
      expect(poisoned, rule.id).toBeDefined();
      expect(checkIncidentRule(rule, poisoned!).ok, rule.id).toBe(false);
    }
  });

  it("allows last-id continuation only inside the has_more fallback", () => {
    const rule = INCIDENT_RULES.find((row) => row.id === "IR-02")!;
    expect(kit.ts).toContain("function hasMoreNext(");
    expect(kit.py).toContain("def _has_more_next(");
    expect(checkIncidentRule(rule, kit).ok).toBe(true);
    const tsGate = "if (rec.has_more !== true && rec.hasMore !== true) return undefined;";
    // #92 narrows decoded JSON with the _is_page TypeIs guard instead of isinstance(page, dict).
    const pyGate = 'if not _is_page(page) or (page.get("has_more") is not True and page.get("hasMore") is not True):\n        return None';
    expect(kit.ts).toContain(tsGate);
    expect(kit.py).toContain(pyGate);
    expect(checkIncidentRule(rule, poison(kit, { ts: kit.ts.replace(tsGate, "") })).ok).toBe(false);
    expect(checkIncidentRule(rule, poison(kit, { py: kit.py.replace(pyGate, "if not _is_page(page):\n        return None") })).ok).toBe(false);
  });

  it("scores Harbor and measures MI from the same verdicts", () => {
    const mi = measureMi(verdicts);
    expect(mi.expressible).toBe(INCIDENT_CLASSES.filter((row) => row.klass === "codegen").length);
    expect(mi.expressible).toBeGreaterThan(50);
    expect(mi.blocked).toBeLessThanOrEqual(mi.expressible);
    expect(verdicts.find((row) => row.id === "IR-02")?.ok).toBe(true);
    expect(verdicts.find((row) => row.id === "IR-05")?.ok).toBe(true);
    expect(verdicts.find((row) => row.id === "IR-09")?.ok).toBe(true);
    expect(verdicts.filter((row) => !row.ok)).toEqual([]);
    expect(mi.blocked).toBe(mi.expressible);
    expect(mi.rulesPass).toBe(10);
    expect(mi.rules).toBe(10);
    expect(mi.mi).toBe(100);
    expect(mi.rulePct).toBe(100);
  });

  it("keeps an explicit null on the wire against the reference server (wd-034)", async () => {
    const spec = readFileSync(resolve("test/fixtures/null-clear.yaml"), "utf8");
    const clear = parseOpenApi("null-clear", spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-null-"));
    writeGenerated(dir, generateSurfaces(clear).files);
    const source = readFileSync(join(dir, "sdk.ts"), "utf8");
    expect(source).toContain("JSON.stringify(payload)");
    expect(source).not.toContain("exclude_unset");
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    const out = join(dir, ".sdk.js");
    writeFileSync(out, js);
    // The reference server is the stand-in. No operation of this spec lists, creates or reads an item, so no
    // caller can learn an id it holds and the PATCH answers 404; what the client put on the wire is read
    // from the server's own record of the request.
    const seen: Array<{ method: string; path: string; body: Buffer }> = [];
    const server = await startReferenceServer(clear, 0, { observe: (request) => seen.push(request) });
    try {
      const mod = await import(pathToFileURL(out).href);
      const Client = mod[clientClassName(clear)];
      const client = new Client({ baseUrl: server.url });
      const patch = client.items.patchItem ?? client.items.patch ?? client.items.updateItem ?? client.items.update;
      await patch("item_1", { rating: null }).catch((error: unknown) => expect(String(error)).toMatch(/404/));
      expect(client.lastRequest?.body).toEqual({ rating: null });
      expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual(["PATCH /items/item_1"]);
      expect(JSON.parse(seen[0]!.body.toString("utf8"))).toEqual({ rating: null });
    } finally {
      await server.close();
    }
  });
});
