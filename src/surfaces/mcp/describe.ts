/**
 * The text of the MCP surface (design-pr7 4.10, 5.7): tool descriptions from facts only, the tool titles the table
 * already chose, and the server instructions. The description rule itself lives in the kit runtime
 * (src/kit-runtime/mcp/describe.ts), so the server describes a tool with the same function the generator snapshots;
 * this module gives it the table's tool index.
 *
 * Reads the kit table only.
 */
import type { KitTable, OperationRow, OpKey } from "../../kit-runtime/core/row.js";
import { untrusted } from "../../kit-runtime/core/sanitize.js";
import { isGated } from "../../kit-runtime/core/safety.js";
import { plainText, toolDescription as describeRow } from "../../kit-runtime/mcp/describe.js";
import { metaToolNames } from "../../kit-runtime/mcp/search.js";
import { mcpCallable } from "../../kit-runtime/mcp/tools.js";

/** The longest a tool title may be. The table's title rule keeps every title within it (src/kit-table/build.ts). */
export const TOOL_TITLE_MAX = 80;
/** Server instructions stay under this many characters. */
export const INSTRUCTIONS_MAX = 1_500;

const listedCache = new WeakMap<KitTable, { rows: OperationRow[]; toolOf: Map<OpKey, string> }>();

/**
 * The rows a client sees under the default settings, in table order, and the tool of each operation: every row with
 * an argument form whose tool name is the first of its name (the server's own rule, src/kit-runtime/mcp/app.ts).
 */
export function listedRows(table: KitTable): { rows: OperationRow[]; toolOf: ReadonlyMap<OpKey, string> } {
  let found = listedCache.get(table);
  if (!found) {
    const rows: OperationRow[] = [];
    const toolOf = new Map<OpKey, string>();
    const taken = new Set<string>();
    for (const row of table.operations) {
      if (!mcpCallable(row) || taken.has(row.mcp.tool)) continue;
      taken.add(row.mcp.tool);
      rows.push(row);
      toolOf.set(row.key, row.mcp.tool);
    }
    found = { rows, toolOf };
    listedCache.set(table, found);
  }
  return found;
}

/** The description of one tool: at most four sentences of facts (src/kit-runtime/mcp/describe.ts). */
export function toolDescription(row: OperationRow, table: KitTable): string {
  const { toolOf } = listedRows(table);
  return describeRow(row, (key) => toolOf.get(key));
}

/**
 * The title of one tool: the table's, which the table made unique and at most TOOL_TITLE_MAX characters. A title
 * that is taken or too long is a table bug and stops the generation.
 */
export function toolTitle(row: OperationRow, taken: ReadonlySet<string>): string {
  const title = row.mcp.title;
  if (title.length === 0 || title.length > TOOL_TITLE_MAX) throw new Error(`kit table: the MCP title of ${row.key} is ${title.length} characters; titles are 1 to ${TOOL_TITLE_MAX}`);
  if (taken.has(title.toLowerCase())) throw new Error(`kit table: the MCP title ${JSON.stringify(title)} of ${row.key} is taken by another tool`);
  return title;
}

/**
 * What the server tells a client in its initialize result: plain text, under INSTRUCTIONS_MAX characters, every
 * sentence a fact of this kit. The kit owner's own text (lockstep.yaml `mcp.instructions`) comes first; sentences
 * are dropped from the end when the whole would not fit.
 */
export function serverInstructions(table: KitTable, own?: string, listMode: "tools" | "search" = "tools"): string {
  const { rows, toolOf } = listedRows(table);
  const names = metaToolNames(table.identity);
  const gated = rows.filter((row) => isGated(row));
  const money = gated.some((row) => row.safety.class === "money");
  const destructive = gated.some((row) => row.safety.class === "destructive");
  // A first call a model makes on its own: never one that needs a human's approval.
  const byKey = new Map(rows.map((row) => [row.key, row]));
  // In search mode a first call goes through the read tool, so only a read qualifies.
  const first = table.goldenPath
    .filter((key) => byKey.has(key) && !isGated(byKey.get(key)!) && (listMode === "tools" || byKey.get(key)!.safety.class === "read"))
    .map((key) => toolOf.get(key))
    .filter((tool): tool is string => tool !== undefined)
    .slice(0, 3);
  const search = listMode === "search";
  const sentences = [
    search
      ? `Tools for the ${plainText(table.identity.product)} API: the API has more operations than fit in one tool list, so ${names.search} finds an operation, ${names.describe} shows its arguments, what it returns and where valid ids come from, ${names.read} runs an operation that only reads, and ${names.write} runs one that changes data.`
      : `Tools for the ${plainText(table.identity.product)} API: each tool is one API operation, and its description says what it returns and where valid ids come from.`,
    gated.length
      ? `Tools that ${[money ? "move money" : undefined, destructive ? "delete data" : undefined, !money && !destructive ? "change data" : undefined].filter(Boolean).join(" or ")} need a human's approval for each call: the server asks through the client, or returns a link for the user to open.`
      : undefined,
    "A result is JSON: the answer is under result (under unvalidated when it did not match the documented type), the next page under page, and a cut answer says so under truncated.",
    "A failed call says why, whether anything was sent, and which tool to call next.",
    first.length ? (search ? `A good first call: ${names.read} with tool set to ${first.join(", or ")}.` : `A good first call: ${first.join(", ")}.`) : undefined,
    search
      ? "When the list holds one tool per operation instead (the server started with --mode tools), call each tool directly."
      : `When the list holds ${names.search} instead of one tool per operation, search first, then ${names.describe}, then call through ${names.read} or ${names.write}.`,
    `${names.whoami} shows the account and the API environment in use.`,
  ].filter((sentence): sentence is string => sentence !== undefined);
  const head = own !== undefined && own.trim() !== "" ? plainText(own) : undefined;
  const out: string[] = [];
  let length = 0;
  for (const sentence of head !== undefined ? [head, ...sentences] : sentences) {
    const next = length + (out.length ? 1 : 0) + sentence.length;
    if (next >= INSTRUCTIONS_MAX) {
      if (out.length === 0) out.push(sentence.slice(0, INSTRUCTIONS_MAX - 1));
      break;
    }
    out.push(sentence);
    length = next;
  }
  return untrusted(out.join(" "), "model", { maxChars: INSTRUCTIONS_MAX - 1 });
}
