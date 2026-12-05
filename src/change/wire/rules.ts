/**
 * The rule table every wire row is read against: the generated oasdiff model, plus the native
 * differ's rules. A native fallback rule is the oasdiff rule it stands in for (its "twin"), under the
 * id "lockstep/<family>.<twin id>", so a native row has the twin's level, direction, effect, message
 * and argument roles, and its sentence reads the same. The five always-on families have no twin and
 * are written here.
 */
import type { Direction, WireEffect, WireLevel } from "../model.js";
import { MODEL_RULES, type ArgRole, type ModelRule } from "./model-table.js";

export type NativeFamily = "operation" | "param" | "body" | "media" | "response" | "header" | "security" | "schema" | "event" | "style" | "operation-id" | "dispatch" | "pagination";

/** Families produced beside oasdiff: what oasdiff waives as open, or does not model. */
export const ALWAYS_FAMILIES: ReadonlySet<NativeFamily> = new Set<NativeFamily>(["event", "style", "operation-id", "dispatch", "pagination"]);

/** The twins the fallback differ uses, by family. */
const TWINS: Readonly<Record<string, NativeFamily>> = {
  "api-path-removed-without-deprecation": "operation",
  "endpoint-added": "operation",
  "endpoint-deprecated": "operation",
  "new-required-request-parameter": "param",
  "new-optional-request-parameter": "param",
  "request-parameter-removed": "param",
  "request-parameter-became-required": "param",
  "request-parameter-became-optional": "param",
  "request-parameter-type-changed": "param",
  "request-parameter-enum-value-removed": "param",
  "request-parameter-enum-value-added": "param",
  "request-parameter-max-length-decreased": "param",
  "request-parameter-max-length-increased": "param",
  "request-parameter-default-value-changed": "param",
  "request-parameter-max-decreased": "param",
  "request-parameter-min-increased": "param",
  "request-body-added-required": "body",
  "request-body-added-optional": "body",
  "request-body-removed": "body",
  "request-body-became-required": "body",
  "request-body-became-optional": "body",
  "request-body-media-type-added": "media",
  "request-body-media-type-removed": "media",
  "response-media-type-added": "media",
  "response-media-type-removed": "media",
  "response-success-status-removed": "response",
  "response-success-status-added": "response",
  "response-non-success-status-removed": "response",
  "response-non-success-status-added": "response",
  "required-response-header-removed": "header",
  "optional-response-header-removed": "header",
  "response-header-added": "header",
  "api-security-added": "security",
  "api-security-removed": "security",
  "new-required-request-property": "schema",
  "new-optional-request-property": "schema",
  "request-property-removed": "schema",
  "request-property-became-required": "schema",
  "request-property-became-optional": "schema",
  "request-property-type-changed": "schema",
  "request-property-enum-value-removed": "schema",
  "request-property-enum-value-added": "schema",
  "request-property-became-nullable": "schema",
  "request-property-became-not-nullable": "schema",
  "request-property-max-length-decreased": "schema",
  "request-property-max-length-increased": "schema",
  "request-property-default-value-changed": "schema",
  "request-property-max-decreased": "schema",
  "request-property-min-increased": "schema",
  "request-property-one-of-added": "schema",
  "request-property-one-of-removed": "schema",
  "request-body-type-changed": "schema",
  "request-body-enum-value-added": "schema",
  "request-body-enum-value-removed": "schema",
  "request-body-became-nullable": "schema",
  "request-body-became-not-nullable": "schema",
  "request-body-one-of-added": "schema",
  "request-body-one-of-removed": "schema",
  "response-required-property-removed": "schema",
  "response-optional-property-removed": "schema",
  "response-required-property-added": "schema",
  "response-optional-property-added": "schema",
  "response-property-became-optional": "schema",
  "response-property-became-required": "schema",
  "response-property-type-changed": "schema",
  "response-property-enum-value-added": "schema",
  "response-property-enum-value-removed": "schema",
  "response-property-became-nullable": "schema",
  "response-property-became-not-nullable": "schema",
  "response-property-default-value-changed": "schema",
  "response-property-one-of-added": "schema",
  "response-property-one-of-removed": "schema",
  "response-body-type-changed": "schema",
  "response-body-became-nullable": "schema",
  "response-body-became-not-nullable": "schema",
  "response-body-one-of-added": "schema",
  "response-body-one-of-removed": "schema",
};

type Own = [id: string, level: WireLevel, direction: Direction, area: string, kind: string, effect: WireEffect, message: string, roles: readonly ArgRole[]];

/** Always-on rules with no oasdiff twin. */
const OWN: readonly Own[] = [
  ["lockstep/event.event-added", "info", "none", "components", "existence", "widens", "the event %s was added", ["event"]],
  ["lockstep/event.event-removed", "error", "none", "components", "existence", "narrows", "the event %s was removed", ["event"]],
  ["lockstep/event.property-removed", "error", "response", "schema", "existence", "widens", "removed the property %s from the payload of the event %s", ["property", "event"]],
  ["lockstep/event.property-added", "info", "response", "schema", "existence", "none", "added the property %s to the payload of the event %s", ["property", "event"]],
  ["lockstep/event.property-became-optional", "error", "response", "schema", "requiredness", "widens", "the property %s of the payload of the event %s became optional", ["property", "event"]],
  ["lockstep/event.property-type-changed", "error", "response", "schema", "type", "incomparable", "the %s of the property %s of the payload of the event %s changed from %s to %s", ["keyword", "property", "event", "value", "value"]],
  ["lockstep/event.enum-value-added", "error", "response", "schema", "values", "widens", "added the new %s enum value to the property %s of the payload of the event %s", ["value", "property", "event"]],
  ["lockstep/event.enum-value-removed", "info", "response", "schema", "values", "narrows", "removed the %s enum value from the property %s of the payload of the event %s", ["value", "property", "event"]],
  ["lockstep/style.param-style-changed", "error", "request", "parameters", "type", "incomparable", "the serialization of the %s request parameter %s changed from %s to %s", ["param-location", "param-name", "value", "value"]],
  ["lockstep/operation-id.changed", "info", "none", "paths", "existence", "none", "the operation id changed from %s to %s on an unchanged route", ["operation-id", "operation-id"]],
  ["lockstep/dispatch.constant-changed", "error", "request", "parameters", "values", "incomparable", "the constant %s %s sent with every call changed from %s to %s", ["param-location", "param-name", "value", "value"]],
  ["lockstep/pagination.scheme-changed", "warning", "response", "responses", "structure", "unknown", "the pagination scheme changed from %s to %s", ["value", "value"]],
];

export function nativeRuleId(family: NativeFamily, twin: string): string {
  return `lockstep/${family}.${twin}`;
}

function build(): Map<string, ModelRule> {
  const out = new Map<string, ModelRule>();
  for (const [twin, family] of Object.entries(TWINS)) {
    const rule = MODEL_RULES.get(twin);
    if (!rule) throw new Error(`native twin ${twin} is not in the oasdiff model table`);
    const id = nativeRuleId(family, twin);
    out.set(id, Object.freeze({ ...rule, id }));
  }
  for (const [id, level, direction, area, kind, effect, message, argRoles] of OWN) {
    out.set(id, Object.freeze({ id, level, direction, area, kind, effect, message, argc: argRoles.length, locations: [], argRoles }));
  }
  return out;
}

export const NATIVE_RULES: ReadonlyMap<string, ModelRule> = build();

/** The rule a wire row is read against: the oasdiff model's, or the native differ's. */
export function wireRule(id: string): ModelRule | undefined {
  return MODEL_RULES.get(id) ?? NATIVE_RULES.get(id);
}

/** The number of rule families the native fallback checks, for the reduced-coverage banner's count of what was not. */
export function uncheckedFamilyCount(): number {
  const covered = new Set([...MODEL_RULES.values()].map((rule) => `${rule.area}/${rule.kind}`));
  const native = new Set([...NATIVE_RULES.values()].map((rule) => `${rule.area}/${rule.kind}`));
  let missing = 0;
  for (const family of covered) if (!native.has(family)) missing += 1;
  return missing;
}
