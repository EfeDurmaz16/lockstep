import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { orderOperations } from "../src/legacy-emit/shared.js";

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

  it("conventionalOrder orders create, get, delete, list instead of spec order", () => {
    const ir = parseOpenApi("pets.yaml", spec);
    expect(orderOperations(ir.resources[0]!.operations, true).map((op) => op.kind)).toEqual(["create", "get", "delete", "list"]);
  });

  // fullDocs, conventionalOrder and blankLineRhythm were style flags of the legacy TypeScript emitter, read off its
  // single-file text; the native pack (src/emit/ts) does not read GenerateStyle, so the three tests went with it.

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
    // Every kit file, not the sdk.ts re-export alone: the module trees and the vendored runtimes too.
    const a = generateSurfaces(ir).files;
    const b = generateSurfaces(ir).files;
    expect(Object.keys(a).length).toBeGreaterThan(50);
    expect(b).toEqual(a);
  });
});
