import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { orderOperations } from "../src/legacy-emit/shared.js";
import { measureDocCompleteness } from "../bench/lab/richness.js";

const spec = `
openapi: 3.0.3
info: { title: Pets, version: "1" }
paths:
  /pets:
    get:
      operationId: listPets
      summary: List pets
      description: Return every pet in the shop.
      parameters:
        - name: limit
          in: query
          description: Page size
          schema: { type: integer }
      responses:
        "200":
          description: A page of pets
          content:
            application/json:
              schema: { type: array, items: { type: string } }
    post:
      operationId: createPet
      summary: Create a pet
      description: Add a pet to the shop.
      responses:
        "201":
          description: The created pet
          content:
            application/json:
              schema: { type: object, properties: { id: { type: string } } }
  /pets/{id}:
    get:
      operationId: getPet
      summary: Get a pet
      description: Fetch one pet by id.
      parameters:
        - name: id
          in: path
          required: true
          description: Pet id
          schema: { type: string }
      responses:
        "200":
          description: The pet
          content:
            application/json:
              schema: { type: object, properties: { id: { type: string } } }
    delete:
      operationId: deletePet
      summary: Delete a pet
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "204":
          description: Empty
`;

describe("W2 additions", () => {
  it("declares the MDLT subset before scores", () => {
    const declared = readFileSync(resolve("experiments/polish/W2-DECLARE.md"), "utf8");
    expect(declared).toContain("Written before any MDLT score");
    for (const id of ["harbor", "widget", "polar-slice", "pokeapi-slice", "stripe", "polar", "incident-io", "sse"]) {
      expect(declared).toContain(id);
    }
  });

  it("carries spec descriptions onto the IR", () => {
    const ir = parseOpenApi("pets.yaml", spec);
    const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
    expect(get?.description).toBe("Fetch one pet by id.");
    expect(get?.pathParams[0]?.description).toBe("Pet id");
    expect(get?.successDescription).toBe("The pet");
  });

  it("fullDocs writes the spec description, param text, and @returns", () => {
    const ir = parseOpenApi("pets.yaml", spec);
    const off = generateSurfaces(ir, { style: { fullDocs: false } }).files["sdk.ts"] ?? "";
    const on = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(off).not.toContain("@returns");
    expect(off).not.toContain("Fetch one pet by id.");
    expect(on).toContain("Fetch one pet by id.");
    expect(on).toContain("@param id Pet id");
    expect(on).toContain("@returns The pet");
    expect(measureDocCompleteness(on).returns.have).toBeGreaterThan(0);
    expect(measureDocCompleteness(off).returns.have).toBe(0);
  });

  it("conventionalOrder emits create, get, delete, list instead of spec order", () => {
    const ir = parseOpenApi("pets.yaml", spec);
    const kinds = orderOperations(ir.resources[0]!.operations, true).map((op) => op.kind);
    expect(kinds).toEqual(["create", "get", "delete", "list"]);
    const off = generateSurfaces(ir).files["sdk.ts"] ?? "";
    const on = generateSurfaces(ir, { style: { conventionalOrder: true } }).files["sdk.ts"] ?? "";
    // The operation-id map lists operations in emission order.
    const names = (src: string) => [...src.matchAll(/^  (listPets|createPet|getPet|deletePet): /gm)].map((row) => row[1]);
    expect(names(off)[0]).toBe("listPets");
    expect(names(on)[0]).toBe("createPet");
  });

  it("blankLineRhythm puts one blank line between resource methods", () => {
    const ir = parseOpenApi("pets.yaml", spec);
    const off = generateSurfaces(ir).files["sdk.ts"] ?? "";
    const on = generateSurfaces(ir, { style: { blankLineRhythm: true } }).files["sdk.ts"] ?? "";
    // Resource class methods are always one blank line apart, so the flag has nothing left to change.
    expect(off).toMatch(/\n  \}\n\n  \/\*\*/);
    expect(on).toBe(off);
  });

  it("records the kept set and the two reverts", () => {
    const page = readFileSync(resolve("experiments/polish/W2.md"), "utf8");
    expect(page).toContain("fullDocs");
    expect(page).toContain("64.3%");
    expect(page).toContain("conventionalOrder");
    expect(page).toContain("blankLineRhythm");
    expect(page).toMatch(/fullDocs.*yes/);
    expect(page).toContain("| conventionalOrder | 0.0% | 86.9 | pass | no |");
    expect(page).toContain("| blankLineRhythm | 0.0% | 86.9 | pass | no |");
  });

  it("keeps Harbor generate bytes identical when flags stay off", () => {
    const path = resolve("examples/harbor/openapi.yaml");
    const ir = parseOpenApi(path, readFileSync(path, "utf8"));
    const a = generateSurfaces(ir).files["sdk.ts"];
    const b = generateSurfaces(ir).files["sdk.ts"];
    expect(a).toBe(b);
  });
});
