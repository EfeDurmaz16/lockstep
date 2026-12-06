import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "../../../test/helpers/kit-gen.js";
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
  const ir = specView("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
  const { kit, verdicts } = scoreIncidentKit(ir);

  it("fails a poisoned snippet for each rule", () => {
    const bad: Record<string, GeneratedKit> = {
      "IR-01": poison(kit, { ts: kit.ts.replace(/retry-after/gi, "x-ignore").replace(/Retry-After/g, "X-Ignore") }),
      "IR-02": poison(kit, { ts: `${kit.ts}\nconst after = last_id;\n` }),
      "IR-03": poison(kit, { py: `${kit.py}\nclass Color(Enum):\n    Red = "red",\n` }),
      "IR-04": poison(kit, { ts: `${kit.ts}\n// first-match Multiple matches\n` }),
      "IR-05": poison(kit, { py: kit.py.replace("json.dumps(without_not_given(value)", "json.dumps(value.model_dump(exclude_unset=True)") }),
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

  it("reads toISOString on a Date built in place as a date, and on any other value as wd-080", () => {
    const rule = INCIDENT_RULES.find((row) => row.id === "IR-07")!;
    expect(checkIncidentRule(rule, poison(kit, { mcp: `${kit.mcp}\nconst at = new Date(expiresAt).toISOString();\n` })).ok).toBe(true);
    expect(checkIncidentRule(rule, poison(kit, { mcp: `${kit.mcp}\nconst at = expiresAt.toISOString();\n` })).ok).toBe(false);
  });

  it("allows last-id continuation only inside the has_more fallback", () => {
    const rule = INCIDENT_RULES.find((row) => row.id === "IR-02")!;
    expect(checkIncidentRule(rule, kit).ok).toBe(true);
    // Since PR 6 the fallback is the vendored runtime's afterId stepper (runtime/ts/src/pagination.ts and
    // runtime/python/lockstep_runtime/_paging.py): it continues after the last row only when has_more is true.
    const tsGate = "if (pathValue(body, step.hasMore) !== true || !items.length) return done;";
    const pyGate = 'if value_at(body, step["hasMore"]) is not True or not items:\n            return None';
    expect(kit.ts).toContain(tsGate);
    expect(kit.py).toContain(pyGate);
    expect(checkIncidentRule(rule, poison(kit, { ts: kit.ts.replace(tsGate, "") })).ok).toBe(false);
    expect(checkIncidentRule(rule, poison(kit, { py: kit.py.replace(pyGate, "if not items:\n            return None") })).ok).toBe(false);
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
    const clear = specView("null-clear", spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-null-"));
    writeGenerated(dir, viewKit(clear).files);
    // The reference server is the stand-in. No operation of this spec lists, creates or reads an item, so no
    // caller can learn an id it holds and the PATCH answers 404; what the client put on the wire is read
    // from the server's own record of the request.
    const seen: Array<{ method: string; path: string; body: Buffer }> = [];
    const server = await startReferenceServer(clear, 0, { observe: (request) => seen.push(request) });
    try {
      const mod = (await import(pathToFileURL(join(dir, "sdk.ts")).href)) as Record<string, new (options: { baseUrl: string; apiKey?: string }) => Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>>;
      const Client = mod[clientClassName(clear)]!;
      const client = new Client({ baseUrl: server.url, apiKey: "test" });
      await client.items!.update!("item_1", { rating: null }).catch((error: unknown) => expect(String(error)).toMatch(/404/));
      expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual(["PATCH /items/item_1"]);
      expect(JSON.parse(seen[0]!.body.toString("utf8"))).toEqual({ rating: null });
    } finally {
      await server.close();
    }
  });
});
