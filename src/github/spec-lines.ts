import { specLines } from "../source/lines.js";
import type { Change } from "../impact.js";

/**
 * Map a change to the line of the spec file that caused it, so an annotation
 * lands on the line the author edited. YAML and JSON both parse here (JSON is
 * YAML). When the exact node is gone or unknown, the closest parent that
 * still exists is used, and the line number says less but is never invented.
 */

export interface SpecLocator {
  /** 1-based line of the deepest node on `pointer` that exists, and how many segments resolved. */
  locate(pointer: readonly string[]): { line: number; depth: number } | undefined;
  /** JSON pointer segments for a change, or undefined when the change has no place in the file. */
  pointerFor(change: Change): string[] | undefined;
  /** Line for a change, or undefined when nothing on its pointer exists. */
  lineOf(change: Change): number | undefined;
}

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

export function specLocator(text: string): SpecLocator {
  // The loader's line-aware reader (src/source/lines.ts) parses the text and finds a pointer's line.
  const { root, locate } = specLines(text);
  const plain = root as Record<string, unknown> | null;
  const paths = plain && typeof plain === "object" && plain.paths && typeof plain.paths === "object"
    ? (plain.paths as Record<string, Record<string, { operationId?: unknown }> | null>)
    : {};

  const operationPointer = (operationId: string): string[] | undefined => {
    for (const [route, item] of Object.entries(paths)) {
      if (!item || typeof item !== "object") continue;
      for (const method of HTTP_METHODS) {
        if (item[method]?.operationId === operationId) return ["paths", route, method];
      }
    }
    return undefined;
  };

  const schemaRoot = (): string[] => (plain && typeof plain === "object" && "definitions" in plain && !("components" in plain)
    ? ["definitions"]
    : ["components", "schemas"]);

  const pointerFor = (change: Change): string[] | undefined => {
    const schema = /^schema\.([^.]+)(?:\.(.+))?$/.exec(change.path);
    if (schema) {
      const pointer = [...schemaRoot(), schema[1] ?? ""];
      for (const part of (schema[2] ?? "").split(".").filter(Boolean)) {
        const name = part.replace(/(\[\])+$/, "");
        pointer.push("properties", name);
        for (let i = 0; i < (part.match(/\[\]/g)?.length ?? 0); i += 1) pointer.push("items");
      }
      // A removed enum value or a new required field lives one level down.
      if (change.category === "required-added" || change.category === "required-removed") {
        return [...pointer.slice(0, -2), "required"];
      }
      return pointer;
    }
    const route = /^([A-Z]+) (\/.*)$/.exec(change.path);
    if (route) {
      const method = (route[1] ?? "").toLowerCase();
      const exact = ["paths", route[2] ?? "", method];
      if (locate(exact)?.depth === 3) return exact;
      const byId = change.operationId ? operationPointer(change.operationId) : undefined;
      return byId ?? exact;
    }
    if (change.path === "auth") return locate(["components", "securitySchemes"]) ? ["components", "securitySchemes"] : ["security"];
    const opId = change.operationId ?? change.path.split(".")[0] ?? "";
    return operationPointer(opId) ?? operationPointer(change.path.split(".")[0] ?? "");
  };

  return {
    locate,
    pointerFor,
    lineOf(change: Change): number | undefined {
      const pointer = pointerFor(change);
      return pointer ? locate(pointer)?.line : undefined;
    },
  };
}
