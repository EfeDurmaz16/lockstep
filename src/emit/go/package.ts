/**
 * The Go module files (design-pr6 4.7 emitPackage): go.mod with the kit's
 * module path and the Go floor, and, when sdk.otel is on, the go.mod of the
 * vendored OpenTelemetry bridge with its module path set to the kit's
 * (`<module>/otel`). That one vendored file is rewritten, and the stamp
 * records the rewrite (design-pr6 5.9). Pure.
 */
import { createHash } from "node:crypto";
import type { KitFile } from "../../kit/generate.js";
import type { RuntimeStampEntry } from "../vendor.js";
import { GO_FLOOR, GO_OTEL_DIR, GO_ROOT, type GoKit } from "./kit.js";

export function emitPackage(kit: GoKit): KitFile[] {
  const text = `module ${kit.modulePath}\n\ngo ${GO_FLOOR}\n`;
  return [{ path: `${GO_ROOT}/go.mod`, text: () => text }];
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The vendored files with go/otel/go.mod naming the kit's module: the bridge is a module of its own, and its
 * vendored path (lockstep.local/runtime/otel) could not be fetched by a customer. Its first line is the module
 * directive; the requirements after it are kept as vendored.
 */
export function withOtelModule(kit: GoKit, files: readonly KitFile[], stamp: RuntimeStampEntry): { files: KitFile[]; stamp: RuntimeStampEntry } {
  const path = `${GO_OTEL_DIR}/go.mod`;
  const vendored = files.find((file) => file.path === path);
  if (!vendored) return { files: [...files], stamp };
  const original = vendored.text();
  const newline = original.indexOf("\n");
  const directive = newline < 0 ? original : original.slice(0, newline);
  if (!directive.startsWith("module ")) throw new Error(`${path}: the vendored go.mod does not start with its module directive`);
  const from = directive.slice("module ".length).trim();
  const to = `${kit.modulePath}/otel`;
  const text = `module ${to}${newline < 0 ? "\n" : original.slice(newline)}`;
  return {
    files: files.map((file) => (file.path === path ? { path, text: () => text } : file)),
    stamp: {
      ...stamp,
      rewrites: [...stamp.rewrites, { file: path, from, to }],
      files: stamp.files.map((entry) => (entry.path === path ? { path, sha256: sha256(text) } : entry)),
    },
  };
}
