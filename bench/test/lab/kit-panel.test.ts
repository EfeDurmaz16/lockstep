import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "../../../test/helpers/compat.js";
import { tsSdkSource } from "../../lab/compat.js";
import {
  K14_DROPS,
  K14_FROZEN,
  anonymizeK14,
  decodeK14Ship,
  firstResourceName,
  formatK14Report,
  k14OursFirst,
  excerptGeneratedResource,
  pickVendorFiles,
  prepareK14Excerpt,
  sliceFirstResource,
  writeK14Prompt,
} from "../../lab/kit-panel.js";

const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));

describe("K14 excerpt rule", () => {
  it("picks the first IR resource in alphabetical order", () => {
    expect(firstResourceName(harbor)).toBe("customers");
    const sliced = sliceFirstResource(harbor);
    expect(sliced.resources.map((resource) => resource.name)).toEqual(["customers"]);
    expect(sliced.resources[0]?.operations.some((op) => op.kind === "get" || op.kind === "list")).toBe(true);
  });

  it("takes the sliced client field when the IR name is not the surface namespace", () => {
    const sdk = `
export class ApiError extends Error {}
export class Client {
  lastRequest?: { method: string };
  quotes: {
    /**
     * Accept a quote
     * @example
     * await client.quotes.accept("q_1")
     */
    accept: (quote: string) => Promise<unknown>;
  };
  constructor() {
    this.quotes = {
    accept: (quote) => this.accept(quote),
    };
  }
}
`;
    const excerpt = excerptGeneratedResource(sdk, "accept");
    expect(excerpt).toContain("quotes:");
    expect(excerpt).toContain("accept:");
    expect(excerpt).toContain("@example");
    expect(excerpt).not.toContain("export class ApiError");
  });

  it("builds a generated excerpt from the error types plus that resource only", () => {
    const sliced = sliceFirstResource(harbor);
    const sdk = tsSdkSource(generateSurfaces(sliced).files);
    const prepared = prepareK14Excerpt({
      id: "harbor",
      sdk,
      vendorRoot: "",
      resource: firstResourceName(sliced),
      singular: sliced.resources[0]?.singular ?? "customer",
    });
    expect(prepared.ours).toContain("export class ApiError");
    expect(prepared.ours).toContain("customers");
    expect(prepared.ours).not.toContain("orders");
    expect(prepared.ours).not.toContain("shipments");
    expect(prepared.ours).not.toContain("Harbor");
    expect(prepared.ours).not.toContain("Lockstep");
    expect(prepared.categoryLines.oursResource).toBeGreaterThan(0);
    expect(prepared.categoryLines.oursResource).toBeLessThanOrEqual(30);
    expect(prepared.categoryLines.oursError).toBeGreaterThan(0);
    expect(prepared.categoryLines.oursError).toBeLessThanOrEqual(30);
    expect(prepared.lineCount).toBeGreaterThan(prepared.categoryLines.oursResource);
  });

  it("keeps a 30-line resource budget even when errors are long and the vendor side is short", () => {
    const sliced = sliceFirstResource(harbor);
    const sdk = tsSdkSource(generateSurfaces(sliced).files);
    const vendor = mkdtempSync(join(tmpdir(), "k14-vendor-"));
    mkdirSync(join(vendor, "src", "resources"), { recursive: true });
    writeFileSync(join(vendor, "src", "error.ts"), "export class VendorError extends Error {}\n");
    writeFileSync(
      join(vendor, "src", "resources", "customers.ts"),
      "export class Customers {\n  async list() { return []; }\n}\n",
    );
    const prepared = prepareK14Excerpt({
      id: "harbor",
      sdk,
      vendorRoot: vendor,
      resource: "customers",
      singular: "customer",
    });
    expect(prepared.ours).toContain("customers");
    expect(prepared.ours).toContain("export class ApiError");
    expect(prepared.categoryLines.oursResource).toBeGreaterThan(0);
    expect(prepared.categoryLines.oursError).toBeLessThanOrEqual(30);
    expect(prepared.theirsLineCount).toBeLessThan(prepared.lineCount);
    expect(prepared.shortfall.theirsError).toBeGreaterThan(0);
    expect(prepared.selection.theirsErrorFile).toContain("error.ts");
    expect(prepared.selection.theirsResourceFile).toContain("customers.ts");
    expect(prepared.selection.resourceFallback).toBe(false);
  });

  it("records a shortfall instead of backfilling when a category is missing", () => {
    const sliced = sliceFirstResource(harbor);
    const sdk = tsSdkSource(generateSurfaces(sliced).files);
    const vendor = mkdtempSync(join(tmpdir(), "k14-noerr-"));
    mkdirSync(join(vendor, "src", "resources"), { recursive: true });
    writeFileSync(join(vendor, "src", "resources", "customers.ts"), "export class Customers {\n  async list() { return []; }\n}\n");
    const prepared = prepareK14Excerpt({
      id: "harbor",
      sdk,
      vendorRoot: vendor,
      resource: "customers",
      singular: "customer",
    });
    expect(prepared.categoryLines.theirsError).toBe(0);
    expect(prepared.shortfall.theirsError).toBe(30);
    expect(prepared.categoryLines.theirsResource).toBeGreaterThan(0);
    expect(prepared.theirs).toContain("Customers");
    expect(prepared.theirs).not.toContain("export class ApiError");
  });

  it("picks vendor files mechanically and records a fallback", () => {
    const vendor = mkdtempSync(join(tmpdir(), "k14-fallback-"));
    mkdirSync(join(vendor, "src", "resources"), { recursive: true });
    writeFileSync(join(vendor, "src", "errors.ts"), "export class ApiError {}\n");
    writeFileSync(join(vendor, "src", "resources", "accounts.ts"), "export class Accounts {}\n");
    writeFileSync(join(vendor, "src", "resources", "zones.ts"), "export class Zones {}\n");
    const picked = pickVendorFiles(vendor, "not-a-resource", "not-a-resource");
    expect(picked.errorFile).toContain("errors.ts");
    expect(picked.resourceFile).toContain("accounts.ts");
    expect(picked.resourceFallback).toBe(true);
  });

  it("skips package index files and matches a trailing resource name", () => {
    const vendor = mkdtempSync(join(tmpdir(), "k14-index-"));
    mkdirSync(join(vendor, "lib", "rest", "api", "v2010"), { recursive: true });
    mkdirSync(join(vendor, "models", "errors"), { recursive: true });
    mkdirSync(join(vendor, "models", "components"), { recursive: true });
    writeFileSync(join(vendor, "index.d.ts"), "export = lib;\n");
    writeFileSync(join(vendor, "lib", "rest", "api", "v2010", "account.d.ts"), "export class Account {\n  sid: string;\n}\n");
    writeFileSync(join(vendor, "models", "components", "benefitgranterror.d.ts"), "export class BenefitGrantError {}\n");
    writeFileSync(join(vendor, "models", "errors", "sdkerror.d.ts"), "export class SDKError extends Error {}\n");
    const picked = pickVendorFiles(vendor, "api20100401account", "account");
    expect(picked.resourceFile).toContain("account.d.ts");
    expect(picked.resourceFile).not.toContain("index.d.ts");
    expect(picked.resourceFallback).toBe(false);
    expect(picked.errorFile).toContain("sdkerror.d.ts");
  });

  it("strips banners and every frozen brand on both sides", () => {
    const text = anonymizeK14(`
/* Code generated by Speakeasy. DO NOT EDIT. */
export class StripeClient {
  token: process.env.LOCKSTEP_TOKEN
}
export class StripeError {}
new OpenAI(); new Anthropic(); new Twilio(); new Plaid();
export class Cloudflare {} export class Square {} export class Adyen {}
export class Polar {} export class Shopify {} export class Zendesk {}
export class Linear {} export class Resend {} export class Clerk {}
export class DigitalOcean {}
`);
    expect(text).not.toMatch(/Speakeasy|DO NOT EDIT|LOCKSTEP_TOKEN|Stripe|OpenAI|Anthropic|Twilio|Plaid|Cloudflare|Square|Adyen|Polar|Shopify|Zendesk|Linear|Resend|Clerk|DigitalOcean|Lockstep/i);
    expect(text).toContain("VendorError");
  });

  it("asks which sample is hand written and never says one side is generated", () => {
    const prompt = writeK14Prompt([
      { id: "stripe", oursFirst: false, ours: "export class ApiError {}", theirs: "export class VendorError {}" },
    ]);
    expect(prompt).toMatch(/hand written|handwritten/i);
    expect(prompt).not.toMatch(/generated|Lockstep|Stripe/i);
    expect(prompt).toContain("## Pair 1");
    expect(prompt).toContain("Sample A");
    expect(prompt).toContain("Sample B");
  });

  it("keeps oursFirst deterministic and decodes ship votes", () => {
    expect(k14OursFirst("stripe")).toBe(false);
    expect(k14OursFirst("stripe")).toBe(k14OursFirst("stripe"));
    expect(decodeK14Ship("a", true)).toBe("ours");
    expect(decodeK14Ship("b", true)).toBe("theirs");
    expect(decodeK14Ship("a", false)).toBe("theirs");
    expect(decodeK14Ship("neither", true)).toBe("neither");
  });

  it("freezes the fifteen-vendor list and records mechanical drops before any score", () => {
    expect(K14_FROZEN).toEqual([
      "stripe",
      "openai",
      "anthropic",
      "twilio",
      "plaid",
      "cloudflare",
      "square",
      "adyen",
      "polar",
      "shopify",
      "zendesk",
      "linear",
      "resend",
      "clerk",
      "digitalocean",
    ]);
    expect(K14_DROPS.linear).toMatch(/no public/i);
    expect(K14_DROPS.shopify).toMatch(/no official/i);
    expect(K14_DROPS.linear).not.toMatch(/lose|score|taste/i);
  });

  it("reports per-reviewer spread and does not write the K10 panel path", () => {
    const k10 = readFileSync(resolve("experiments/benchmark/PANEL.md"), "utf8");
    const body = formatK14Report({
      pairs: [
        {
          id: "stripe",
          kept: true,
          dropReason: null,
          specOps: 621,
          firstResource: "account",
          oursFirst: false,
          lineCount: 40,
          theirsLineCount: 40,
          categoryLines: { oursResource: 20, oursError: 20, theirsResource: 20, theirsError: 20 },
          shortfall: { oursResource: 10, oursError: 10, theirsResource: 10, theirsError: 10 },
          oursFile: "sdk.ts",
          theirsErrorFile: "esm/Error.js",
          theirsResourceFile: "esm/resources/Accounts.js",
          resourceFallback: false,
          specSource: "cached",
        },
      ],
      panel: [
        {
          reviewer: "opus",
          pair: "stripe",
          readabilityA: 4,
          readabilityB: 8,
          ergonomicsA: 4,
          ergonomicsB: 8,
          ship: "a",
          handwritten: "a",
          note: "A has named methods.",
          handwrittenWhy: "A looks curated.",
        },
        {
          reviewer: "sol",
          pair: "stripe",
          readabilityA: 5,
          readabilityB: 7,
          ergonomicsA: 5,
          ergonomicsB: 7,
          ship: "a",
          handwritten: "a",
          note: "A is easier to call.",
          handwrittenWhy: "B is uniform.",
        },
        {
          reviewer: "grok",
          pair: "stripe",
          readabilityA: 3,
          readabilityB: 6,
          ergonomicsA: 4,
          ergonomicsB: 6,
          ship: "a",
          handwritten: "unsure",
          note: "A is smaller.",
          handwrittenWhy: "Not sure.",
        },
      ],
    });
    expect(body).toContain("opus");
    expect(body).toContain("sol");
    expect(body).toContain("grok");
    expect(body).toContain("MB");
    expect(body).toContain("why they preferred the vendor");
    expect(body).toContain("A has named methods.");
    expect(body).toMatch(/spread|3-8|3–8|readability spread/i);
    expect(readFileSync(resolve("experiments/benchmark/PANEL.md"), "utf8")).toBe(k10);
  });
});
