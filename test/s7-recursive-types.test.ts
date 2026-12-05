import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";

// A discriminated hierarchy where base and subtypes reference each other, the
// mongoatlas/slack shape: base = oneOf(subtypes) + its own properties, each
// subtype = allOf(base ref, own properties). A bare `type X = Base | {...}`
// emission is a TS2456 cycle; allOf must merge, not union.
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Containers", version: "1" },
  servers: [{ url: "https://containers.example" }],
  paths: {
    "/containers": {
      get: {
        operationId: "listContainers",
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Container" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Container: {
        type: "object",
        discriminator: {
          propertyName: "providerName",
          mapping: {
            AWS: "#/components/schemas/AwsContainer",
            GCP: "#/components/schemas/GcpContainer",
          },
        },
        oneOf: [{ $ref: "#/components/schemas/AwsContainer" }, { $ref: "#/components/schemas/GcpContainer" }],
        properties: {
          id: { type: "string" },
          providerName: { type: "string", enum: ["AWS", "GCP"] },
        },
      },
      AwsContainer: {
        allOf: [
          { $ref: "#/components/schemas/Container" },
          { type: "object", properties: { vpcId: { type: "string" } } },
        ],
      },
      GcpContainer: {
        allOf: [
          { $ref: "#/components/schemas/Container" },
          { type: "object", properties: { network: { type: "string" } } },
        ],
      },
    },
  },
});

describe("s7: recursive discriminated hierarchies strict-compile", () => {
  const surfaces = generateSurfaces(parseOpenApi("containers.json", SPEC));

  it("merges allOf(base, own) instead of emitting a union cycle", () => {
    // Through the compiler: the subtype carries the base's own fields, its own fields and the stamped
    // discriminator, and the base is the union of its subtypes.
    const dir = mkdtempSync(join(tmpdir(), "lockstep-s7-probe-"));
    writeGenerated(dir, surfaces.files);
    writeFileSync(join(dir, "probe.ts"), `import type { AwsContainer, Container, GcpContainer } from "./sdk.ts";
const aws: AwsContainer = { providerName: "AWS", vpcId: "v", id: "i" };
export const base: Container = aws;
export const union: (AwsContainer | GcpContainer)[] = [base];
// @ts-expect-error the AWS subtype stamps its discriminator
export const wrong: AwsContainer = { providerName: "GCP" };
`);
    expect(strictTypeErrors(dir, ["probe.ts"])).toEqual([]);
  });

  it("strict-compiles with zero errors", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-s7-"));
    writeGenerated(dir, surfaces.files);
    const errors = strictTypeErrors(dir, ["sdk.ts"]);
    expect(errors).toBeDefined();
    expect(errors).toEqual([]);
  });
});
