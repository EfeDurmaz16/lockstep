import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  W1_C1_SPECS,
  W1_DECLARED_IDS,
  measureDocCompleteness,
  measureSpecRichness,
  pearson,
  provenanceOf,
} from "../../lab/richness.js";

describe("W1 richness", () => {
  it("freezes the declared subset before any RICHNESS score is required", () => {
    const declared = readFileSync(resolve("experiments/polish/DECLARE.md"), "utf8");
    expect(W1_DECLARED_IDS).toHaveLength(98);
    for (const id of W1_DECLARED_IDS) {
      expect(declared).toContain(id);
    }
    expect(declared).toContain("Written before any MR or MQ score");
    expect(W1_C1_SPECS.find((row) => row.id === "anthropic")?.path).toBeUndefined();
    expect(declared).toContain("anthropic");
    expect(declared).toContain("skip");
  });

  it("counts operation descriptions, not summaries, and schema examples", () => {
    const spec = `
openapi: 3.0.3
info: { title: T, version: "1" }
paths:
  /pets:
    get:
      summary: List pets
      description: Return every pet.
      parameters:
        - name: limit
          in: query
          description: Page size
          schema: { type: integer }
    post:
      summary: Create a pet
      parameters:
        - name: dry
          in: query
          schema: { type: boolean }
components:
  schemas:
    Pet:
      type: object
      example: { id: "p1" }
      properties:
        id: { type: string }
    Tag:
      type: object
      properties:
        id: { type: string }
`;
    const mr = measureSpecRichness(spec);
    expect(mr.ops).toEqual({ have: 1, total: 2, rate: 0.5 });
    expect(mr.params).toEqual({ have: 1, total: 2, rate: 0.5 });
    expect(mr.schemas).toEqual({ have: 1, total: 2, rate: 0.5 });
  });

  it("scores MQ all-four only when description, params, returns, and a runnable example exist", () => {
    const sdk = `
export class Client {
  /**
   * Return one pet.
   * @param id Pet id.
   * @returns The pet.
   * @example
   * await client.pets.get("p1")
   */
  async get(id: string, opts?: RequestOptions): Promise<Pet> { return this.request("GET", "/pets"); }

  /**
   * List pets
   * @example
   * await client.pets.list()
   */
  async list(opts?: RequestOptions): Promise<Pet[]> { return this.request("GET", "/pets"); }

  async create(body: Pet, opts?: RequestOptions): Promise<Pet> { return this.request("POST", "/pets"); }
}
`;
    const mq = measureDocCompleteness(sdk);
    expect(mq.description).toEqual({ have: 2, total: 3, rate: 2 / 3 });
    expect(mq.params.have).toBe(2);
    expect(mq.returns.have).toBe(1);
    expect(mq.example.have).toBe(2);
    expect(mq.allFour).toEqual({ have: 1, total: 3, rate: 1 / 3 });
  });

  it("maps corpus source_kind onto the declared provenance groups", () => {
    expect(provenanceOf("official-github")).toBe("vendor-authored");
    expect(provenanceOf("official-docs")).toBe("vendor-authored");
    expect(provenanceOf("openapi-directory")).toBe("community");
    expect(provenanceOf("local")).toBe("fixture");
  });

  it("returns r=0 when a series is constant", () => {
    expect(pearson([1, 2, 3], [5, 5, 5])).toEqual({ r: 0, n: 3 });
  });

  it("keeps the W1 richness page honest about n and the zero all-four", () => {
    const page = readFileSync(resolve("experiments/polish/RICHNESS.md"), "utf8");
    expect(page).toContain("n=98");
    expect(page).toContain("0.0%");
    expect(page).toContain("Output problem first");
    expect(page).toContain("Vendor-authored MR ops 85.4%");
    expect(page).toContain("community 48.0%");
    expect(page).not.toMatch(/—/);
  });
});
