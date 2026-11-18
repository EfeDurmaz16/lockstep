import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PARITY_DIFF_PATH,
  PARITY_DIMENSIONS,
  PARITY_EXCERPT_DIR,
  PARITY_VENDORS,
  measureExcerpt,
  measurePair,
  parityDiffIssues,
} from "../../lab/parity-diff.js";

const theirs = `
export declare class Keys extends APIResource {
    /**
     * Create a production key for the workspace.
     *
     * @example
     * await client.keys.create({ name: 'prod' })
     */
    create(body: KeyCreateParams, options?: RequestOptions): APIPromise<Key>;
    create(body: KeyCreateParams, options?: RequestOptions): APIPromise<Key>;

    /**
     * List keys
     */
    list(query?: KeyListParams, options?: RequestOptions): APIPromise<Key[]>;
}
`.trim();

const ours = `
keys: {
    /**
     * List keys
     * @param query Query parameters.
     * operationId: keys-list
     */
    list: (query?: { after?: string }, opts?: RequestOptions) => Promise<Key[]>;
    /**
     * Create a key
     * @param body Request body.
     * operationId: keys-create
     */
    create: (body: { name: string }, opts?: RequestOptions) => Promise<Key>;
  };
`.trim();

describe("P1 structural diff", () => {
  it("freezes twelve dimensions and five family-2 vendors", () => {
    expect(PARITY_DIMENSIONS.map((row) => row.id)).toEqual([
      "lines_per_method",
      "param_style",
      "exported_types",
      "overloads",
      "method_order",
      "return_type",
      "first_ten_lines",
      "blank_line_rhythm",
      "identifier_casing",
      "resource_composition",
      "errors_referenced",
      "comment_density",
    ]);
    expect(PARITY_VENDORS.map((row) => row.id)).toEqual(["openai", "cloudflare", "anthropic", "polar", "vercel"]);
    expect(PARITY_VENDORS.map((row) => row.generator)).toEqual([
      "Stainless",
      "Stainless",
      "Stainless",
      "Speakeasy",
      "Speakeasy",
    ]);
  });

  it("measures every dimension on a named-class versus inline-property pair", () => {
    const rows = measurePair({ id: "openai", theirs, ours, specMethods: ["list", "create"] });
    expect(rows.map((row) => row.id)).toEqual(PARITY_DIMENSIONS.map((row) => row.id));
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId.param_style?.theirs).toMatch(/named/);
    expect(byId.param_style?.ours).toMatch(/inline/);
    expect(byId.overloads?.theirs).toMatch(/create/);
    expect(byId.overloads?.ours).toBe("none");
    expect(byId.return_type?.theirs).toBe("wrapper");
    expect(byId.return_type?.ours).toBe("named");
    expect(byId.resource_composition?.theirs).toBe("subclass");
    expect(byId.resource_composition?.ours).toBe("property");
    expect(byId.method_order?.ours).toMatch(/list, create/);
    expect(measureExcerpt("export type Grant = {\n  id: string;\n};\n\nexport declare class AlreadyActiveSubscriptionError extends Error {\n}\n").values.resource_composition).toBe("type module");
    expect(byId.errors_referenced?.theirs).toBe("no");
    expect(byId.errors_referenced?.ours).toBe("no");
    const measured = measureExcerpt(theirs);
    for (const dim of PARITY_DIMENSIONS) {
      expect(measured.values[dim.id].length).toBeGreaterThan(0);
    }
  });

  it("writes one three-column table per vendor and keeps the raw excerpts", () => {
    const markdown = readFileSync(resolve(PARITY_DIFF_PATH), "utf8");
    expect(parityDiffIssues(markdown)).toEqual([]);
    for (const vendor of PARITY_VENDORS) {
      expect(markdown).toContain(`## ${vendor.id}`);
      expect(readFileSync(resolve(PARITY_EXCERPT_DIR, `${vendor.id}-ours.ts`), "utf8").trim().length).toBeGreaterThan(0);
      expect(readFileSync(resolve(PARITY_EXCERPT_DIR, `${vendor.id}-theirs.ts`), "utf8").trim().length).toBeGreaterThan(0);
    }
    expect(markdown).toContain("| Dimension | Theirs | Ours | Difference |");
    expect(markdown).toMatch(/No conclusions/);
  });
});
