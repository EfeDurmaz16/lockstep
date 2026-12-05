/**
 * MCP rules (design-pr8 3.6, the mcp column). A tool is called by name with a JSON object whose keys are the
 * property names, so a renamed property is a break (the key is the name) and a removed one is a minor (a client
 * that still sends it is answered by the server's own schema check, the table's call). Every property is
 * written by the caller (variance "in"); no witness typechecks an agent's call, so every row is confirm "none".
 */
import type { SurfaceRule } from "./index.js";

const TABLE = "design-pr8 3.6 mcp column";

export const MCP_RULES: readonly SurfaceRule[] = Object.freeze([
  // Tools.
  { id: "mcp.tool.removed", symbolKind: "tool", change: "removed", requires: "major", compat: "breaking", confirm: "none",
    message: "the tool {name} is removed", reference: `${TABLE}: method removed` },
  { id: "mcp.tool.renamed", symbolKind: "tool", change: "renamed", requires: "major", compat: "breaking", confirm: "none",
    message: "the tool {old} is now {name}", reference: `${TABLE}: method renamed without an alias` },
  { id: "mcp.tool.added", symbolKind: "tool", change: "added", requires: "minor", compat: "additive", confirm: "none",
    message: "{name} is a new tool", reference: `${TABLE}: an added symbol is additive` },
  { id: "mcp.tool.origin-changed", symbolKind: "tool", change: "origin-changed", requires: "major", compat: "breaking", confirm: "none",
    message: "the tool {name} now calls a different endpoint", reference: `${TABLE}: origin-changed` },
  { id: "mcp.tool.deprecated", symbolKind: "tool", change: "deprecated", requires: "patch", compat: "cosmetic", confirm: "none",
    message: "the tool {name} is deprecated", reference: `${TABLE}: deprecated` },

  // Tool properties.
  { id: "mcp.property.added-required", symbolKind: "tool-property", change: "added", required: true, requires: "major", compat: "breaking", confirm: "none",
    message: "the tool {owner} has a new required property {name}", reference: `${TABLE}: param added, required` },
  { id: "mcp.property.added", symbolKind: "tool-property", change: "added", required: false, requires: "minor", compat: "additive", confirm: "none",
    message: "the tool {owner} has a new optional property {name}", reference: `${TABLE}: an added optional param is additive` },
  { id: "mcp.property.removed", symbolKind: "tool-property", change: "removed", requires: "minor", compat: "behavioral", confirm: "none",
    message: "the tool {owner} no longer takes the property {name}", reference: `${TABLE}: param removed (in) is a minor` },
  { id: "mcp.property.renamed", symbolKind: "tool-property", change: "renamed", requires: "major", compat: "breaking", confirm: "none",
    message: "the property {old} of the tool {owner} is now {name}", reference: `${TABLE}: positional param renamed is major (the key is the name)` },
  { id: "mcp.property.became-required", symbolKind: "tool-property", change: "now-required", requires: "major", compat: "breaking", confirm: "none",
    message: "the property {name} of the tool {owner} is now required", reference: `${TABLE}: param now required` },
  { id: "mcp.property.became-optional", symbolKind: "tool-property", change: "now-optional", requires: "minor", compat: "additive", confirm: "none",
    message: "the property {name} of the tool {owner} is now optional", reference: `${TABLE}: field now-optional (in)` },
  { id: "mcp.property.type-narrowed", symbolKind: "tool-property", change: "type-narrowed", requires: "major", compat: "breaking", confirm: "none",
    message: "the property {name} of the tool {owner} now takes {to} instead of {from}", reference: `${TABLE}: param type narrowed (in)` },
  { id: "mcp.property.type-changed", symbolKind: "tool-property", change: "type-changed", requires: "major", compat: "breaking", confirm: "none",
    message: "the property {name} of the tool {owner} now takes {to} instead of {from}", reference: `${TABLE}: param type changed (in); a JSON value keeps its type` },
  { id: "mcp.property.type-widened", symbolKind: "tool-property", change: "type-widened", requires: "minor", compat: "additive", confirm: "none",
    message: "the property {name} of the tool {owner} now also takes {to}", reference: `${TABLE}: param type widened (in)` },
  { id: "mcp.property.member-removed", symbolKind: "tool-property", change: "member-removed", requires: "major", compat: "breaking", confirm: "none",
    message: "the property {name} of the tool {owner} no longer accepts the value {member}", reference: `${TABLE}: enum member removed` },
  { id: "mcp.property.member-added", symbolKind: "tool-property", change: "member-added", requires: "minor", compat: "additive", confirm: "none",
    message: "the property {name} of the tool {owner} now also accepts the value {member}", reference: `${TABLE}: enum member added` },
  { id: "mcp.property.deprecated", symbolKind: "tool-property", change: "deprecated", requires: "patch", compat: "cosmetic", confirm: "none",
    message: "the property {name} of the tool {owner} is deprecated", reference: `${TABLE}: deprecated` },
  { id: "mcp.property.origin-changed", symbolKind: "tool-property", change: "origin-changed", requires: "major", compat: "breaking", confirm: "none",
    message: "the property {name} of the tool {owner} now sends a different field", reference: `${TABLE}: origin-changed` },
] satisfies SurfaceRule[]);
