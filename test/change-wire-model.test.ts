import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MODEL_RULES, MODEL_SHA256, MODEL_VERSION } from "../src/change/wire/model-table.js";
import type { OasdiffRow } from "../src/change/wire/oasdiff.js";
import { OASDIFF_PIN } from "../src/change/wire/pin.js";
import { recoverArgs, stripSharedSchema, templateRegex } from "../src/change/wire/recover-args.js";
import { oasdiffFingerprint } from "../src/change/wire/resolve.js";
import { NATIVE_RULES } from "../src/change/wire/rules.js";
import { deviationOf, SEVERITY_DEVIATIONS, severityOf } from "../src/change/wire/severity.js";

// The generator script is plain JavaScript; its one export the test reads is typed here.
const GENERATOR: string = "../scripts/oasdiff-model.mjs";
const { holeRoles } = (await import(GENERATOR)) as { holeRoles: (message: string) => string[] };

const PIN_DIR = join(import.meta.dirname, "fixtures/change/oasdiff-pin");
const OLD_DIR = join(import.meta.dirname, "fixtures/change/oasdiff/recorded");

function rowsOf(path: string): OasdiffRow[] {
  const bytes = readFileSync(path);
  return JSON.parse((path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8")) as OasdiffRow[];
}

/** Every row the pinned binary recorded: the 40 singles, the Acme pair and Intercom 2.14 to 2.16. */
function pinnedRows(): Array<{ pair: string; row: OasdiffRow }> {
  const out: Array<{ pair: string; row: OasdiffRow }> = [];
  for (const name of readdirSync(join(PIN_DIR, "singles")).sort()) for (const row of rowsOf(join(PIN_DIR, "singles", name))) out.push({ pair: name, row });
  for (const row of rowsOf(join(PIN_DIR, "acme.oasdiff.json"))) out.push({ pair: "acme", row });
  for (const row of rowsOf(join(PIN_DIR, "intercom/changelog.json.gz"))) out.push({ pair: "intercom", row });
  return out;
}

describe("the oasdiff pin and the generated model table", () => {
  it("names one version: the table is generated from the pinned tag", () => {
    expect(MODEL_VERSION).toBe(OASDIFF_PIN.version);
    expect(MODEL_SHA256).toBe(OASDIFF_PIN.modelSha256);
    expect(OASDIFF_PIN.version).toBe("1.38.0");
  });

  it("pins a sha256 per platform and an asset per platform", () => {
    for (const platform of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"] as const) {
      expect(OASDIFF_PIN.archiveSha256[platform]).toMatch(/^[0-9a-f]{64}$/);
      expect(OASDIFF_PIN.assets[platform]).toMatch(/^(darwin|linux)_/);
    }
    expect(OASDIFF_PIN.urlTemplate).toContain("{version}");
  });

  it("holds the model's 784 rules with one role per hole and no hole of unknown role", () => {
    expect(MODEL_RULES.size).toBe(784);
    for (const rule of MODEL_RULES.values()) {
      expect(rule.argRoles.length, rule.id).toBe(rule.argc);
      expect(rule.argRoles, rule.id).not.toContain("unknown");
      expect(holeRoles(rule.message), rule.id).toEqual(rule.argRoles);
    }
  });

  it("gives the roles the resolver and the grouper read", () => {
    expect(MODEL_RULES.get("response-property-type-changed")!.argRoles).toEqual(["property", "keyword", "value", "value", "status"]);
    expect(MODEL_RULES.get("request-parameter-enum-value-added")!.argRoles).toEqual(["value", "param-location", "param-name"]);
    expect(MODEL_RULES.get("response-optional-property-added")!.argRoles).toEqual(["property", "status"]);
    expect(MODEL_RULES.get("response-header-type-changed")!.argRoles).toEqual(["header", "keyword", "value", "value", "status"]);
  });

  it("builds every native twin from a rule the table holds", () => {
    expect(NATIVE_RULES.size).toBeGreaterThan(70);
    for (const rule of NATIVE_RULES.values()) {
      expect(rule.id.startsWith("lockstep/"), rule.id).toBe(true);
      expect(rule.argRoles.length, rule.id).toBe((rule.message.match(/%[sv]/g) ?? []).length);
    }
  });
});

describe("recoverArgs", () => {
  it("parses every pinned fixture row and reproduces oasdiff's own fingerprint from the arguments", () => {
    const rows = pinnedRows();
    let parsed = 0;
    let fingerprints = 0;
    const misses: string[] = [];
    for (const { pair, row } of rows) {
      const rule = MODEL_RULES.get(row.id);
      const got = recoverArgs(row, rule);
      if (!got.recovered) {
        misses.push(`${pair} ${row.id}: ${row.text}`);
        continue;
      }
      parsed += 1;
      expect(got.args.length).toBe(rule!.argc);
      // oasdiff prints a number with two decimals ("10000.00") but fingerprints the number itself ("10000").
      const asNumber = got.args.map((value) => (/^-?\d+\.\d\d$/.test(value) ? String(Number(value)) : value));
      const fp = (args: string[]) => oasdiffFingerprint(row.id, row.operation, row.path, args);
      if (row.fingerprint && (fp(got.args) === row.fingerprint || fp(asNumber) === row.fingerprint)) fingerprints += 1;
    }
    console.log(`recoverArgs: ${parsed} of ${rows.length} pinned rows parsed; ${fingerprints} reproduce oasdiff's fingerprint`);
    expect(misses).toEqual([]);
    expect(parsed).toBe(rows.length);
    expect(fingerprints).toBe(rows.length);
    expect(rows.length).toBeGreaterThan(1100);
  });

  it("parses the rows recorded before the pin (same version, fields trimmed)", () => {
    let total = 0;
    let parsed = 0;
    for (const name of readdirSync(OLD_DIR).filter((file) => file.endsWith(".oasdiff.json"))) {
      for (const row of rowsOf(join(OLD_DIR, name))) {
        total += 1;
        if (recoverArgs(row, MODEL_RULES.get(row.id)).recovered) parsed += 1;
      }
    }
    expect(parsed).toBe(total);
  });

  it("strips backticks, keeps an argument that itself holds backticks, and reads the shared-schema suffix", () => {
    const rule = MODEL_RULES.get("request-body-any-of-added")!;
    const got = recoverArgs({ id: rule.id, text: "added `subschema #3: message_type: `whatsapp`.` to the request body `anyOf` list", level: 1 }, rule);
    expect(got).toEqual({ args: ["subschema #3: message_type: `whatsapp`."], recovered: true });
    const shared = recoverArgs(
      { id: "response-optional-property-removed", text: "removed the optional property `data/items/x` from the response with the `200` status (shared schema: `contact`)", level: 1 },
      MODEL_RULES.get("response-optional-property-removed"),
    );
    expect(shared).toEqual({ args: ["data/items/x", "200"], recovered: true, sharedSchema: "contact" });
    expect(stripSharedSchema("a b")).toEqual({ text: "a b" });
  });

  it("keeps a row it cannot parse, without arguments", () => {
    expect(recoverArgs({ id: "no-such-rule", text: "x", level: 2 }, undefined)).toEqual({ args: [], recovered: false });
    const rule = MODEL_RULES.get("request-parameter-removed")!;
    expect(recoverArgs({ id: rule.id, text: "reworded in a newer oasdiff", level: 2 }, rule)).toEqual({ args: [], recovered: false });
    expect(templateRegex(rule.message).source.startsWith("^")).toBe(true);
  });
});

describe("severity", () => {
  it("maps error to high, warning to medium, info to info", () => {
    expect(severityOf(MODEL_RULES.get("request-parameter-removed"), "warning")).toBe("medium");
    expect(severityOf(MODEL_RULES.get("endpoint-added"), "info")).toBe("info");
    expect(severityOf(MODEL_RULES.get("response-required-property-removed"), "error")).toBe("high");
    expect(severityOf(undefined, "error")).toBe("high");
  });

  it("applies the two written deviation classes, each with a reason", () => {
    expect(severityOf(MODEL_RULES.get("response-property-enum-value-added"), "error")).toBe("medium");
    expect(severityOf(MODEL_RULES.get("response-property-one-of-added"), "error")).toBe("medium");
    expect(severityOf(MODEL_RULES.get("response-property-if-removed"), "error")).toBe("high");
    const constraint = deviationOf(MODEL_RULES.get("request-property-max-length-decreased"), "error");
    expect(constraint?.to).toBe("high");
    expect(constraint?.apiAxisOnly).toBe(true);
    for (const deviation of SEVERITY_DEVIATIONS) expect(deviation.reason.length).toBeGreaterThan(40);
  });
});
