/**
 * What every document of the docs renderer reads: the model, the kit table, the example set, the install plan,
 * the docs pages in model order, and small text helpers. The renderer builds it once per generation.
 */
import type { ClientModel, OperationContract } from "../../client/model.js";
import { examplePages } from "../../examples/catalog.js";
import type { ExampleSet } from "../../examples/render.js";
import { exampleIdOf } from "../../examples/types.js";
import type { KitTable, OperationRow, TypeRow, UseRow } from "../../kit-runtime/core/row.js";
import type { OperationKey } from "../../match/key.js";
import type { ClientConfigs, InstallPlan } from "../mcp/install.js";
import type { NotCovered } from "../registry.js";

export interface DocsPage {
  /** The file slug: reference/<slug>.md, examples/<lang>/<slug>.*. */
  readonly slug: string;
  /** OperationContract.docs.page joined with "." ("orders.items"). */
  readonly title: string;
  /** The operations the docs target keeps on this page, in model order. */
  readonly operations: readonly OperationRow[];
}

export interface DocsInput {
  readonly model: ClientModel;
  readonly table: KitTable;
  readonly examples: ExampleSet;
  readonly install: InstallPlan;
  /** The MCP client commands and blocks of the install plan (src/surfaces/mcp/install.ts clientConfigs). */
  readonly clients: ClientConfigs;
  readonly pages: readonly DocsPage[];
  /** The spec's info.description, as written. */
  readonly description?: string;
  /** By OperationRow.key. */
  readonly rows: ReadonlyMap<string, OperationRow>;
  readonly types: ReadonlyMap<string, TypeRow>;
  /** The page slug of each operation the docs keep. */
  readonly pageOf: ReadonlyMap<string, string>;
  /** The oldest runtime each package supports, as its manifest declares it. */
  readonly requirements: Requirements;
  /** A MIGRATION.md is written beside the docs. */
  readonly migration: boolean;
  /** What the kit does not carry in full; the README lists it. */
  readonly notCovered?: NotCovered;
  /** The kit's copy of its spec, when it holds one. */
  readonly specCopy?: string;
}

export interface Requirements {
  readonly node: string;
  readonly python: string;
  readonly go: string;
}

/** The docs pages of a model: every operation the docs target keeps, grouped by OperationContract.docs.page. */
export function docsPages(model: ClientModel, table: KitTable): DocsPage[] {
  const slugs = examplePages(model);
  const rows = new Map(table.operations.map((row) => [row.key, row] as const));
  const pages = new Map<string, { slug: string; title: string; operations: OperationRow[] }>();
  for (const contract of model.operations.values()) {
    if (!contract.names.docs) continue;
    const slug = slugs.get(contract.key)!;
    let page = pages.get(slug);
    if (!page) pages.set(slug, (page = { slug, title: contract.docs.page.join(".") || "api", operations: [] }));
    const row = rows.get(contract.key);
    if (row) page.operations.push(row);
  }
  return [...pages.values()];
}

export function docsInput(model: ClientModel, table: KitTable, examples: ExampleSet, install: InstallPlan, clients: ClientConfigs, description: string | undefined, requirements: Requirements, release: { migration?: boolean; notCovered?: NotCovered; specCopy?: string } = {}): DocsInput {
  const pages = docsPages(model, table);
  return {
    model,
    table,
    examples,
    install,
    clients,
    requirements,
    migration: release.migration === true,
    ...(release.notCovered ? { notCovered: release.notCovered } : {}),
    ...(release.specCopy ? { specCopy: release.specCopy } : {}),
    pages,
    pageOf: new Map(pages.flatMap((page) => page.operations.map((row) => [row.key, page.slug] as const))),
    ...(description?.trim() ? { description } : {}),
    rows: new Map(table.operations.map((row) => [row.key, row] as const)),
    types: new Map(table.types.map((row) => [row.id, row] as const)),
  };
}

/** One line of prose for a table cell: whitespace collapsed, pipes escaped, no fence can open. */
/**
 * The command as a reader copies it: the path, each positional as <name>, each required flag the context cannot
 * fill as --flag <name>, and --data <json> for a required body no field flag covers.
 */
export function cliUsage(bin: string, row: OperationRow): string {
  const positionals = row.inputs.filter((input) => input.position !== undefined).sort((a, b) => a.position! - b.position!).map((input) => `<${input.wire}>`);
  const flags = row.inputs.filter((input) => input.position === undefined && input.flag && input.required && !input.context).flatMap((input) => [input.flag!, `<${input.wire}>`]);
  // A required body that no field flag covers is given whole with --data.
  const data = row.body?.required && !row.inputs.some((input) => input.in === "body" && input.flag) ? ["--data", "<json>"] : [];
  return [bin, ...row.cli.path, ...positionals, ...flags, ...data].join(" ");
}

export function cell(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim().replace(/\|/g, "\\|").replace(/`{3,}/g, "``");
}

/** The first sentence of a text, or the text when it has no sentence end. */
export function firstSentence(text: string | undefined): string | undefined {
  const plain = text?.replace(/\s+/g, " ").trim();
  if (!plain) return undefined;
  return /^(.+?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain;
}

/** The type of a use as a reader sees it: a declared type's name, a scalar's kind, a list as `T[]`. */
export function typeText(use: UseRow | undefined, types: ReadonlyMap<string, TypeRow>, depth = 0): string {
  if (!use) return "none";
  const nullable = use.nullable ? " or null" : "";
  if ("scalar" in use) {
    const scalar = use.scalar;
    const base = scalar.k === "literal" ? JSON.stringify(scalar.value) : scalar.k === "string" && scalar.format ? `string (${scalar.format})` : scalar.k;
    return `${base}${nullable}`;
  }
  const row = types.get(use.ref);
  if (!row) return `${use.ref}${nullable}`;
  const shape = row.shape;
  if (depth < 2 && shape.k === "array") return `${typeText(shape.items, types, depth + 1)}[]${nullable}`;
  if (depth < 2 && shape.k === "enum" && shape.values.length <= 6) return `one of ${shape.values.map((value) => `\`${JSON.stringify(value)}\``).join(", ")}${nullable}`;
  return `${row.name}${nullable}`;
}

/** The minimal example of an operation, when the catalog has one. */
export function minimalId(contract: Pick<OperationContract, "key" | "operationId">): string {
  return exampleIdOf(contract, "minimal");
}

/** The golden path operations that have a minimal example, in golden path order. */
export function goldenExamples(input: DocsInput): OperationContract[] {
  return input.model.goldenPath
    .map((key) => input.model.operations.get(key))
    .filter((contract): contract is OperationContract => contract !== undefined && input.examples.snippet(minimalId(contract), "curl") !== undefined);
}

/** The model's contract of a kit table row. */
export function contractOf(input: Pick<DocsInput, "model">, row: OperationRow): OperationContract {
  const contract = input.model.operations.get(row.key as OperationKey);
  if (!contract) throw new Error(`docs: the kit table row ${row.key} has no contract in the model`);
  return contract;
}

/** A Markdown link to the reference section of an operation. */
export function referenceLink(input: DocsInput, row: OperationRow, from: "root" | "reference"): string {
  const slug = input.pageOf.get(row.key);
  const file = slug ? `${from === "root" ? "reference/" : ""}${slug}.md` : "api.md";
  return `${file}#${row.docs.anchor}`;
}
