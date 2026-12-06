// What the author of a code block asks of the judges, read from the fence (design PR 9 section 3.6):
// `lockstep:` keys in the info string or in an HTML or MDX comment right before the fence, the markers
// rustdoc and twoslash already use, and a title that says the example is wrong on purpose. A key that is
// not understood is kept in unknownKeys, so the report can name it once per page.
import { operationKey } from "../match/key.js";
import type { FenceContract } from "./types.js";

export type { FenceContract } from "./types.js";

/** Splits "a b=c d='e f'" into words, keeping a quoted value whole. */
function words(text: string): string[] {
  const out: string[] = [];
  const re = /([^\s=,"']+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s,]*)))?/g;
  for (let match = re.exec(text); match; match = re.exec(text)) {
    const value = match[2] ?? match[3] ?? match[4];
    out.push(value === undefined ? match[1]! : `${match[1]}=${value}`);
  }
  return out;
}

/** The `lockstep:` key list of an info string: everything after the first "lockstep:" token. */
function infoKeys(info: string): string[] | undefined {
  const at = info.search(/(?:^|[\s,{])lockstep:/);
  if (at === -1) return undefined;
  // A renderer appends its own attributes ("theme={...}"); they are not lockstep keys.
  const rest = info.slice(info.indexOf("lockstep:", at) + "lockstep:".length).replace(/(?:^|\s)[\w-]+=\{[\s\S]*$/, "");
  return words(rest);
}

// "<!-- lockstep: ... -->" or an MDX comment "{/* lockstep: ... */}" directly before the fence.
function commentKeys(comment: string | undefined): string[] | undefined {
  if (!comment) return undefined;
  const match = /(?:<!--|\{\s*\/\*)\s*lockstep:\s*([\s\S]*?)\s*(?:-->|\*\/\s*\})/.exec(comment) ?? /^\s*lockstep:\s*([\s\S]*?)\s*$/.exec(comment);
  return match ? words(match[1]!) : undefined;
}

const CHECKS = new Set<FenceContract["check"]>(["auto", "static", "compile", "run", "skip"]);
const OUTPUTS = new Set<NonNullable<FenceContract["output"]>>(["exact", "shape", "ellipsis"]);

function applyKeys(keys: readonly string[], contract: FenceContract): void {
  for (const word of keys) {
    const eq = word.indexOf("=");
    const key = (eq === -1 ? word : word.slice(0, eq)).toLowerCase();
    const value = eq === -1 ? undefined : word.slice(eq + 1);
    if (value === undefined && CHECKS.has(key as FenceContract["check"])) {
      contract.check = key as FenceContract["check"];
      continue;
    }
    if (key === "check" && value && CHECKS.has(value as FenceContract["check"])) {
      contract.check = value as FenceContract["check"];
      continue;
    }
    if ((key === "expect-fails" || key === "fails" || key === "expect-fail") && value === undefined) {
      contract.expect = { ...contract.expect, fails: true };
      continue;
    }
    if (key === "status" && value && /^\d{3}$/.test(value)) {
      contract.expect = { ...contract.expect, status: Number(value) };
      continue;
    }
    if (key === "error" && value) {
      contract.expect = { ...contract.expect, error: value };
      continue;
    }
    if (key === "operation" && value) {
      const parts = /^([A-Za-z]+)[\s:](\S+)$/.exec(value.trim());
      if (parts) {
        contract.operation = operationKey(parts[1]!, parts[2]!);
        continue;
      }
    }
    if (key === "session" && value) {
      contract.session = value;
      continue;
    }
    if (key === "output" && value && OUTPUTS.has(value as NonNullable<FenceContract["output"]>)) {
      contract.output = value as FenceContract["output"];
      continue;
    }
    contract.unknownKeys.push(word);
  }
}

/** rustdoc info tokens and twoslash annotations. Undefined when the block carries none. */
function foreign(info: string, code: string): Pick<FenceContract, "check" | "expect"> | undefined {
  const tokens = info.split(/[\s,]+/).filter(Boolean).map((token) => token.toLowerCase());
  if (tokens.some((token) => token === "ignore" || token.startsWith("ignore-"))) return { check: "skip" };
  if (tokens.includes("compile_fail")) return { check: "compile", expect: { fails: true } };
  if (tokens.includes("should_panic")) return { check: "run", expect: { fails: true } };
  if (tokens.includes("no_run")) return { check: "compile" };
  const errors = /^\s*\/\/\s*@errors:\s*(.+)$/m.exec(code);
  if (errors) return { check: "compile", expect: { fails: true, error: errors[1]!.trim() } };
  return undefined;
}

/** Wrong on purpose: judged statically and expected to fail. */
const WRONG_TITLE = /^\s*(bad|incorrect|wrong|don['’]?t|do not|avoid)\b/i;
/** Old on purpose: not judged. */
const OLD_TITLE = /^\s*(before|deprecated|legacy|old)\b/i;

/**
 * Reads `lockstep:` keys in the info string (a fence opened as "ts lockstep:skip"), an HTML or MDX comment directly before the fence
 * ("<!-- lockstep: expect-fails status=404 -->"), foreign markers (rustdoc ignore, no_run, compile_fail, should_panic;
 * twoslash "// @errors:"), and a title that starts with a negative marker (Bad, Incorrect, Wrong, Don't, Before, Deprecated).
 * Precedence: the info string over the comment (both are read, the info string wins a key both set), then foreign markers,
 * then the title. A title marker is a hint only: Bad, Incorrect, Wrong and Don't mean static and expected to fail; Before and
 * Deprecated mean skip.
 */
export function parseFenceContract(info: string, commentBefore: string | undefined, title: string | undefined, code: string): FenceContract {
  const contract: FenceContract = { check: "auto", unknownKeys: [], source: "default" };
  const fromComment = commentKeys(commentBefore);
  const fromInfo = infoKeys(info);
  if (fromComment) {
    applyKeys(fromComment, contract);
    contract.source = "comment";
  }
  if (fromInfo) {
    applyKeys(fromInfo, contract);
    contract.source = "info-string";
  }
  if (fromComment || fromInfo) return contract;
  const marked = foreign(info, code);
  if (marked) return { ...contract, ...marked, source: "foreign" };
  if (title && WRONG_TITLE.test(title)) return { ...contract, check: "static", expect: { fails: true }, source: "title-marker" };
  if (title && OLD_TITLE.test(title)) return { ...contract, check: "skip", source: "title-marker" };
  return contract;
}
