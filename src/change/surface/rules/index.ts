/**
 * The surface rule catalog (design-pr8 2.4, 3.6): one row per (symbol kind, change, variance, param kind,
 * required) a target can show, with the semver level it requires and where the rule comes from.
 *
 * The CLI and MCP catalogs are built (rules/cli.ts, rules/mcp.ts). The TypeScript, Python and Go catalogs are
 * empty until their language lanes land (they need PR 6's emitters); a change on those targets falls back to
 * "<target>.unclassified" in diff.ts, which requires a major and asks a witness to confirm it.
 */
import type { ChangeKind, Compat, Level, ParamKind, SurfaceChange, SurfaceTarget, SymbolKind, Variance } from "../../model.js";
import { CLI_RULES } from "./cli.js";
import { MCP_RULES } from "./mcp.js";

export type RuleTarget = "ts" | "py" | "go" | "cli" | "mcp";

export interface SurfaceRule {
  id: `${RuleTarget}.${string}`;
  symbolKind: SymbolKind | readonly SymbolKind[];
  change: ChangeKind;
  variance?: Variance;
  paramKind?: ParamKind;
  /** Set when the row holds only for a required (true) or an optional (false) symbol: "flag added, required". */
  required?: boolean;
  /** Level in mode "compile". */
  requires: Level;
  /** Level in mode "pragmatic", when it differs. */
  pragmatic?: Level;
  compat: Compat;
  /** required: the level stands only when a witness line on the symbol fails on head; else it drops to `unconfirmed`.
   *  consistency: the witness is run and a disagreement is reported as a rule defect; the witness result wins.
   *  none: no witness can show it (a CLI flag, an MCP property, a deprecation). */
  confirm: "required" | "consistency" | "none";
  /** Default "minor". */
  unconfirmed?: Level;
  /** The sentence template. Placeholders: {name} {owner} {member} {from} {to} {old}. */
  message: string;
  hint?: string;
  /** Where the rule comes from: "apidiff README: struct fields", "griffe _function_incompatibilities", "regrade T19". */
  reference: string;
}

export const RULES: Readonly<Record<SurfaceTarget, readonly SurfaceRule[]>> = Object.freeze({
  ts: Object.freeze([]),
  python: Object.freeze([]),
  go: Object.freeze([]),
  cli: CLI_RULES,
  mcp: MCP_RULES,
});

/** The prefix rule ids use for a target ("python" is "py"). */
export function ruleTarget(target: SurfaceTarget): RuleTarget {
  return target === "python" ? "py" : target;
}

export type RuleQuery = Pick<SurfaceChange, "symbolKind" | "change" | "variance"> & { paramKind?: ParamKind; required?: boolean };

/** The first row of the target's catalog that matches. A row field left unset matches any value. */
export function ruleFor(target: SurfaceTarget, change: RuleQuery): SurfaceRule | undefined {
  return RULES[target].find((rule) => {
    const kinds: readonly SymbolKind[] = typeof rule.symbolKind === "string" ? [rule.symbolKind] : rule.symbolKind;
    if (!kinds.includes(change.symbolKind) || rule.change !== change.change) return false;
    if (rule.variance !== undefined && rule.variance !== change.variance) return false;
    if (rule.paramKind !== undefined && rule.paramKind !== change.paramKind) return false;
    if (rule.required !== undefined && rule.required !== change.required) return false;
    return true;
  });
}

const BY_ID: ReadonlyMap<string, SurfaceRule> = new Map(Object.values(RULES).flatMap((rules) => rules.map((rule) => [rule.id, rule] as const)));

/** A catalog row by its id, across every target. */
export function ruleById(id: string): SurfaceRule | undefined {
  return BY_ID.get(id);
}

/** The fallback row for a change no catalog row covers: a major that a witness must confirm, else a patch. */
export function unclassifiedRule(target: SurfaceTarget): SurfaceRule {
  return {
    id: `${ruleTarget(target)}.unclassified`,
    symbolKind: [],
    change: "type-changed",
    requires: "major",
    compat: "breaking",
    confirm: "required",
    unconfirmed: "patch",
    message: "{name} changed in a way no rule classifies",
    reference: "design-pr8 3.6: no rule means major, confirmed by a witness, else patch",
  };
}
