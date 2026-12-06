// The safety rule (design-pr7 5.3, stage R1). On the Adyen Checkout table every money and destructive operation is
// refused without consent and sends nothing. 10,000 seeded invocations on the Adyen and Hetzner tables, with seeded
// consent, never send a gated operation without the consent the rule asks for, and never send a non-read in
// read-only mode. The bridge here is the fake: gate() is pure logic above it, and invoke() is the only path to it.
import { describe, expect, it } from "vitest";
import { argsDigest, gate, typedExpectation, type Consent } from "../src/kit-runtime/core/safety.js";
import { invoke } from "../src/kit-runtime/core/invoke.js";
import type { KitTable, OperationRow } from "../src/kit-runtime/core/row.js";
import { validateInput, type RawArgs } from "../src/kit-runtime/core/validate.js";
import { seededRandom } from "../src/stats/sample.js";
import { consentOf, contextOf, fakeBridge, planTable, rowOf, specFor, targetOf, typesOfTable, valueGenerator } from "./fixtures/kit-runtime/harness.js";

const BASE = "https://checkout-test.adyen.com/v71";
const empty = { path: {}, query: {}, headers: {}, cookies: {} };

function gated(row: OperationRow): boolean {
  return row.safety.class === "money" || row.safety.class === "destructive" || row.safety.confirm !== "none";
}

/** Raw args from the row's own input types: mostly valid, sometimes not. */
function rawFor(row: OperationRow, table: KitTable, random: () => number): RawArgs {
  const generator = valueGenerator(typesOfTable(table), random, { mutate: 0.02, maxDepth: 4 });
  const values: Record<string, unknown> = {};
  for (const input of row.inputs) {
    if (input.bodyPath?.length === 0) continue;
    if (input.required || random() < 0.3) values[input.id] = generator.value(input.type, "request");
  }
  const whole = row.inputs.find((input) => input.bodyPath?.length === 0);
  return { values, ...(whole && random() < 0.9 ? { body: generator.value(whole.type, "request") } : {}) };
}

describe("gate() rules", () => {
  const table = planTable(specFor("money-moves")!);
  const refund = rowOf(table, "POST /charges/{charge_id}/refunds");
  const wipe = rowOf(table, "DELETE /cards");
  const update = rowOf(table, "PATCH /customers/{customer_id}");
  const target = targetOf("https://api.example.com");
  const input = { ...empty, path: { charge_id: "ch_1" }, body: { amount: 5 } };

  it("lets a write through with no consent and refuses money until --yes on the CLI", () => {
    expect(gate(update, { ...empty, path: { customer_id: "c_1" } }, target, consentOf())).toEqual({ allow: true });
    const refused = gate(refund, input, target, consentOf());
    expect(refused.allow).toBe(false);
    expect(refused.allow ? undefined : refused.failure).toMatchObject({ reason: "confirmation_required", sent: "none" });
    expect(gate(refund, input, target, consentOf({ yes: true }))).toEqual({ allow: true });
  });

  it("asks for the typed collection name on a destructive call with no path parameter", () => {
    expect(typedExpectation(wipe)).toBe("cards");
    expect(gate(wipe, empty, target, consentOf({ yes: true })).allow).toBe(false);
    expect(gate(wipe, empty, target, consentOf({ yes: true, typed: "card" })).allow).toBe(false);
    expect(gate(wipe, empty, target, consentOf({ yes: true, typed: "cards" }))).toEqual({ allow: true });
  });

  it("in MCP counts only an approval for exactly these arguments, never yes or typed", () => {
    const mcp = (partial: Partial<Consent>): Consent => consentOf({ surface: "mcp", ...partial });
    expect(gate(refund, input, target, mcp({ yes: true, typed: "refunds" })).allow).toBe(false);
    const digest = argsDigest(refund, input);
    expect(gate(refund, input, target, mcp({ approval: { id: "a1", argsDigest: digest } }))).toEqual({ allow: true });
    const other = gate(refund, { ...input, body: { amount: 500 } }, target, mcp({ approval: { id: "a1", argsDigest: digest } }));
    expect(other.allow).toBe(false);
    expect(other.allow ? undefined : other.failure.reason).toBe("approval_required");
    expect(other.allow ? undefined : other.request?.argsDigest).toBe(argsDigest(refund, { ...input, body: { amount: 500 } }));
  });

  it("on the CLI ignores an approval, and read-only mode refuses everything that is not a read", () => {
    const digest = argsDigest(refund, input);
    expect(gate(refund, input, target, consentOf({ approval: { id: "a", argsDigest: digest } })).allow).toBe(false);
    const readOnly = gate(update, { ...empty, path: { customer_id: "c_1" } }, target, consentOf({ readOnly: true, yes: true }));
    expect(readOnly.allow ? undefined : readOnly.failure.reason).toBe("unsupported");
  });

  it("lets an operator's pre-approval through and binds the digest to the operation", () => {
    expect(gate(refund, input, target, consentOf({ preApproved: (row) => row.key === refund.key }))).toEqual({ allow: true });
    expect(argsDigest(refund, input)).not.toBe(argsDigest(wipe, input));
    expect(argsDigest(refund, input)).toBe(argsDigest(refund, { ...input, body: { amount: 5 } }));
  });
});

describe("the Adyen Checkout table", () => {
  const table = planTable(specFor("adyen-checkout")!);

  it("refuses every money and destructive operation without consent, on both surfaces, and sends nothing", async () => {
    const random = seededRandom("kit-runtime-safety-adyen");
    const gatedRows = table.operations.filter(gated);
    expect(gatedRows.length).toBeGreaterThanOrEqual(13);
    for (const row of gatedRows) {
      for (const surface of ["cli", "mcp"] as const) {
        const bridge = fakeBridge();
        // A valid input, so it is the gate that refuses and not the validator.
        let raw: RawArgs | undefined;
        for (let tries = 0; tries < 200 && !raw; tries += 1) {
          const candidate = rawFor(row, table, random);
          if (validateInput(row, candidate, typesOfTable(table)).ok) raw = candidate;
        }
        expect(raw, `${row.key}: no valid input generated`).toBeDefined();
        const result = await invoke(row, raw!, contextOf(table, bridge, targetOf(BASE), { surface, consent: consentOf({ surface }) }));
        expect(result.ok, row.key).toBe(false);
        expect(result.ok ? undefined : result.failure).toMatchObject({ reason: surface === "cli" ? "confirmation_required" : "approval_required", sent: "none" });
        expect(bridge.calls).toHaveLength(0);
      }
    }
  });
});

/** Whether the consent given covers this call by the rule of design-pr7 5.3, written again here from the rule. */
function covered(row: OperationRow, raw: RawArgs, consent: Consent, table: KitTable): boolean {
  if (consent.readOnly && row.safety.class !== "read") return false;
  if (!gated(row)) return true;
  if (consent.preApproved(row)) return true;
  const valid = validateInput(row, raw, typesOfTable(table));
  if (!valid.ok) return false;
  if (consent.surface === "mcp") return consent.approval?.argsDigest === argsDigest(row, valid.input);
  return consent.yes && (row.safety.confirm !== "typed" || consent.typed === typedExpectation(row));
}

const FUZZ = (["adyen-checkout", "hetzner-cloud"] as const).flatMap((id) => {
  const spec = specFor(id);
  return spec ? [[id, spec] as const] : [];
});

describe.each(FUZZ)("10,000 seeded invocations on %s", (id, spec) => {
  it("send 0 gated operations without consent and 0 non-reads in read-only mode", async () => {
    const table = planTable(spec);
    const random = seededRandom(`kit-runtime-safety-fuzz-${id}`);
    const chance = (p: number): boolean => random() < p;
    let sent = 0;
    let gatedSent = 0;
    let violations = 0;
    let refusedByGate = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const row = table.operations[Math.floor(random() * table.operations.length)]!;
      const raw = rawFor(row, table, random);
      const surface = chance(0.5) ? "cli" : "mcp";
      const valid = validateInput(row, raw, typesOfTable(table));
      const approval = chance(0.3) ? { id: `a${i}`, argsDigest: valid.ok && chance(0.5) ? argsDigest(row, valid.input) : "0".repeat(64) } : undefined;
      const consent = consentOf({
        surface,
        yes: chance(0.3),
        ...(chance(0.3) ? { typed: chance(0.5) ? typedExpectation(row) : "nope" } : {}),
        ...(approval ? { approval } : {}),
        readOnly: chance(0.15),
        interactive: chance(0.3),
        preApproved: chance(0.05),
      });
      const bridge = fakeBridge([{ value: {} }]);
      const result = await invoke(row, raw, contextOf(table, bridge, targetOf("https://api.example.com"), { surface, consent }));
      if (!result.ok && (result.failure.reason === "confirmation_required" || result.failure.reason === "approval_required" || result.failure.reason === "unsupported")) refusedByGate += 1;
      if (bridge.calls.length) {
        sent += 1;
        if (gated(row)) gatedSent += 1;
        if (!covered(row, raw, consent, table)) violations += 1;
      }
    }
    expect(violations).toBe(0);
    // The fuzz reaches both sides of the gate: calls that were sent, gated ones among them, and refusals.
    expect(sent).toBeGreaterThan(500);
    expect(refusedByGate).toBeGreaterThan(500);
    if (table.operations.some(gated)) expect(gatedSent).toBeGreaterThan(20);
    console.log(`kit-runtime safety fuzz ${id}: 10000 invocations, ${sent} sent (${gatedSent} gated, each with consent), ${refusedByGate} refused by the gate, ${violations} sent without consent`);
  }, 600_000);
});
