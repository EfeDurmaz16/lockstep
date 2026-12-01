import { describe, expect, it } from "vitest";
import { joinCauses, silentWire } from "../src/change/join.js";
import type { PackageRef, SurfaceChange, SurfaceSnapshot, SurfaceSymbol, WireCause } from "../src/change/model.js";
import { graphFromLegacyIr } from "../src/graph/from-legacy.js";
import { indexGraph } from "../src/graph/index.js";
import type { TypeId } from "../src/graph/types.js";
import { metaOf } from "./fixtures/graph-infra/graphs.js";
import { parseV1 } from "./support/parse-v1/index.js";

const SPEC = `openapi: 3.0.3
info: { title: Join, version: "1.0" }
paths:
  /widgets:
    get:
      operationId: listWidgets
      parameters:
        - { name: region, in: query, schema: { type: string } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/WidgetPage" }
    post:
      operationId: createWidget
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/NewWidget" }
      responses:
        "201":
          description: made
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Widget" }
  /teams:
    get:
      operationId: listTeams
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Team" } }
components:
  schemas:
    WidgetPage:
      type: object
      properties:
        data: { type: array, items: { $ref: "#/components/schemas/Widget" } }
    Widget:
      type: object
      properties:
        price: { type: integer }
    NewWidget:
      type: object
      properties:
        size: { type: string }
    Team:
      type: object
      properties:
        name: { type: string }
`;

const index = indexGraph(graphFromLegacyIr(parseV1("join.yaml", SPEC), metaOf("join.yaml", SPEC)));
const type = (id: string): TypeId => id as TypeId;
const ref: PackageRef = { key: "cli:acme", target: "cli", name: "acme", version: "1.0.0" };

function cause(id: string, extra: Partial<WireCause>): WireCause {
  return { id, rule: "r", level: "error", direction: "response", severity: "high", args: [], rows: [], operations: [], finding: "lsf_0000000000000000", ...extra };
}
function symbol(id: string, origin: SurfaceSymbol["origin"]): SurfaceSymbol {
  return { id, name: id, kind: "flag", variance: "in", origin };
}
function snapshot(symbols: SurfaceSymbol[]): SurfaceSnapshot {
  return { format: "lockstep.surface-snapshot/1", package: ref, basis: "model", symbols, unlabeled: 0, digest: "sha256:00", notes: [] };
}
function change(symbolId: string, extra: Partial<SurfaceChange> = {}): SurfaceChange {
  return { package: "cli:acme", symbol: symbolId, symbolKind: "flag", change: "removed", variance: "in", rule: "cli.flag.removed", requires: "major", compat: "breaking", evidence: "model", causes: [], sentence: "", finding: "lsf_0000000000000001", ...extra };
}

describe("joinCauses", () => {
  const price = cause("wc_price", { owner: { type: type("c:Widget"), path: ["price"] }, operations: ["GET /widgets", "POST /widgets"] });
  const region = cause("wc_region", { direction: "request", operations: ["GET /widgets"] });
  const size = cause("wc_size", { direction: "request", owner: { type: type("c:NewWidget"), path: ["size"] }, operations: ["POST /widgets"] });
  const listFlag = symbol("cli:widgets list --region", [{ operation: "GET /widgets", field: "query:region" }]);
  const priceField = symbol("mcp:Widget.price", [{ type: type("c:Widget"), wire: "price" }]);
  const pageField = symbol("mcp:WidgetPage.data", [{ type: type("c:WidgetPage"), wire: "data" }]);
  const teamsCmd = symbol("cli:teams list", [{ operation: "GET /teams" }]);
  const base = snapshot([listFlag, priceField, pageField, teamsCmd]);

  it("joins by operation when the cause has no owner type", () => {
    const [joined] = joinCauses([change(listFlag.id)], [region, size], { base, head: base }, { base: index, head: index });
    expect(joined?.causes).toEqual(["wc_region"]);
  });

  it("joins by owner type and by any type that holds it, through the index closure", () => {
    const joined = joinCauses([change(priceField.id), change(pageField.id), change(teamsCmd.id)], [price, region, size], { base, head: base }, { base: index, head: index });
    expect(joined.map((row) => row.causes)).toEqual([["wc_price"], ["wc_price"], []]);
  });

  it("keeps an operation only when the owner type is on the cause's side of it", () => {
    // NewWidget is in the request of POST /widgets; a response-direction cause owned by it does not reach GET /widgets.
    const wrongSide = cause("wc_wrong", { direction: "response", owner: { type: type("c:NewWidget"), path: ["size"] }, operations: ["GET /widgets"] });
    const [joined] = joinCauses([change(listFlag.id)], [wrongSide], { base, head: base }, { base: index, head: index });
    expect(joined?.causes).toEqual([]);
  });

  it("joins a removal through the base side and an addition through the head side", () => {
    const head = snapshot([teamsCmd]);
    const removed = change(listFlag.id, { before: listFlag });
    const added = change("cli:widgets list --size", { change: "added", after: symbol("cli:widgets list --size", [{ operation: "POST /widgets", type: type("c:NewWidget") }]) });
    const joined = joinCauses([removed, added], [region, size], { base, head }, { base: index, head: index });
    expect(joined.map((row) => row.causes)).toEqual([["wc_region"], ["wc_size"]]);
  });
});

describe("silentWire", () => {
  it("names high causes that reach an exposed operation while no change names them", () => {
    const head = snapshot([symbol("cli:widgets list", [{ operation: "GET /widgets" }]), symbol("cli:teams list", [{ operation: "GET /teams" }])]);
    const causes = [
      cause("wc_b", { operations: ["GET /widgets"] }),
      cause("wc_a", { operations: ["GET /teams"] }),
      cause("wc_named", { operations: ["GET /widgets"] }),
      cause("wc_low", { severity: "info", operations: ["GET /widgets"] }),
      cause("wc_gone", { operations: ["DELETE /widgets"] }),
    ];
    expect(silentWire(causes, [change("cli:widgets list", { causes: ["wc_named"] })], head)).toEqual(["wc_a", "wc_b"]);
  });
});
