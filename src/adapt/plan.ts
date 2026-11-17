// Plan the SDK call an adapter makes for one operation: which argument gets each path
// parameter, the body and the query. Built from the route binding read off the SDK source;
// where the source could not be traced, conventional positions fill the gap and the plan
// says so in its reasons. A plan that cannot place every path parameter is not emitted.
import { paramKey } from "../routes/normalize.js";
import type { Operation } from "../ir.js";
import type { AdaptLanguage, ArgPlan, BodyField, BodySource, CallPlan, Renames, SdkMethod, SdkRoute } from "./types.js";

/** Wire-to-SDK key renames of a body, nested where the SDK renames inner keys too. */
export function renamesOf(fields: BodyField[]): Renames {
  const out: Renames = {};
  for (const field of fields) {
    const inner = field.inner?.length ? renamesOf(field.inner) : {};
    if (Object.keys(inner).length) out[field.wire] = [field.from, inner];
    else if (field.wire !== field.from) out[field.wire] = field.from;
  }
  return out;
}

/** Body keys whose inner shape went through code the reader could not follow, with what it was. */
export function opaqueFields(body: BodySource | undefined, prefix = ""): string[] {
  if (!body) return [];
  if (body.kind === "opaque") return [`the whole body (${body.ref.path.join(".") || "argument"} goes through a function the reader could not follow)`];
  if (body.kind !== "fields") return [];
  const walk = (fields: BodyField[], at: string): string[] =>
    fields.flatMap((field) => [...(field.opaque ? [`${at}${field.wire} (${field.opaque})`] : []), ...walk(field.inner ?? [], `${at}${field.wire}.`)]);
  return walk(body.fields, prefix);
}

const OPTIONS_NAME = /^(request_?options|options|opts|config|init|signal|headers|extra_headers|timeout)$/i;

function opHoleNames(op: Operation): string[] {
  return [...op.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
}

function setPath(target: Record<string, string>, path: string[], value: string): void {
  target[path.join(".")] = value;
}

interface Slot {
  hole?: string;
  fromPath: Record<string, string>;
  merge?: "body" | "query";
  at?: string;
  renames?: Renames;
  keywords: { name: string; value: ArgPlan | { kind: "bodyField"; field: string } | { kind: "queryField"; field: string } }[];
}

/**
 * The call for `op` through `method`, reaching `route`. `route` is undefined for a name-only
 * mapping, where only conventional positions are available.
 */
export function planCall(op: Operation, method: SdkMethod, route: SdkRoute | undefined, language: AdaptLanguage): CallPlan | undefined {
  const holes = opHoleNames(op);
  const params = method.params;
  const slots: Slot[] = params.map(() => ({ fromPath: {}, keywords: [] }));
  const placed = new Set<string>();
  const binding = route?.binding;
  // 1. Path holes the source traced to a parameter.
  binding?.holes.forEach((ref, index) => {
    const name = holes[index];
    if (!ref || !name || ref.param >= slots.length) return;
    const slot = slots[ref.param]!;
    if (ref.path.length === 0) slot.hole = name;
    else setPath(slot.fromPath, ref.path, name);
    placed.add(name);
  });
  const hasBody = Boolean(op.body) && op.method !== "get";
  const hasQuery = op.queryParams.length > 0;
  let bodyPlaced = !hasBody;
  let queryPlaced = !hasQuery;
  // 2. The body.
  const body = binding?.body;
  if (hasBody && body) {
    if (body.kind === "params") {
      for (const field of body.fields) {
        const slot = slots[field.param];
        if (!slot) continue;
        slot.keywords.push({ name: params[field.param]!.name, value: { kind: "bodyField", field: field.wire } });
      }
      bodyPlaced = true;
    } else if (body.ref.param < slots.length) {
      const slot = slots[body.ref.param]!;
      const renames = body.kind === "fields" ? renamesOf(body.fields) : {};
      if (body.ref.path.length === 1 && body.ref.path[0] !== "[]" && body.kind === "param") slot.at = body.ref.path[0];
      slot.merge = "body";
      if (Object.keys(renames).length) slot.renames = renames;
      bodyPlaced = true;
    }
  }
  // 3. The query.
  if (hasQuery && binding?.query && binding.query.param < slots.length && !slots[binding.query.param]!.merge) {
    slots[binding.query.param]!.merge = "query";
    queryPlaced = true;
  }
  // 4. Gaps: holes by position into leading free parameters, then body, then query.
  const free = (index: number): boolean => {
    const slot = slots[index]!;
    return !slot.hole && !Object.keys(slot.fromPath).length && !slot.merge && !slot.keywords.length && !params[index]!.rest;
  };
  const unplacedHoles = holes.filter((name) => !placed.has(name));
  if (unplacedHoles.length) {
    // A method that already takes one object for its other holes takes these the same way.
    const objectSlot = slots.findIndex((slot) => Object.keys(slot.fromPath).length > 0);
    if (objectSlot >= 0 && binding) {
      for (const name of unplacedHoles) {
        slots[objectSlot]!.fromPath[name] = name;
        placed.add(name);
      }
    } else {
      let cursor = 0;
      for (const name of unplacedHoles) {
        while (cursor < slots.length && (!free(cursor) || OPTIONS_NAME.test(params[cursor]!.name))) cursor += 1;
        if (cursor >= slots.length) break;
        // Python flat clients name the argument after the parameter: get_note(note_id).
        if (language === "py") slots[cursor]!.keywords.push({ name: params[cursor]!.name, value: { kind: "pathParam", name } });
        else slots[cursor]!.hole = name;
        placed.add(name);
        cursor += 1;
      }
    }
  }
  if (holes.some((name) => !placed.has(name))) return undefined;
  if (!bodyPlaced) {
    const objectSlot = slots.findIndex((slot) => Object.keys(slot.fromPath).length > 0 && !slot.merge);
    const index = objectSlot >= 0 ? objectSlot : slots.findIndex((_, slot) => free(slot) && !(language === "py" && OPTIONS_NAME.test(params[slot]!.name)));
    if (index >= 0) {
      slots[index]!.merge = "body";
      bodyPlaced = true;
    }
  }
  if (!queryPlaced) {
    if (language === "py") {
      // Keyword arguments named after query parameters: list_notes(limit=None).
      const byKey = new Map(op.queryParams.map((param) => [paramKey(param.name), param.name]));
      params.forEach((param, index) => {
        const wire = byKey.get(paramKey(param.name));
        if (wire && free(index)) {
          slots[index]!.keywords.push({ name: param.name, value: { kind: "queryField", field: wire } });
          queryPlaced = true;
        }
      });
    }
    if (!queryPlaced) {
      const objectSlot = slots.findIndex((slot) => Object.keys(slot.fromPath).length > 0 && !slot.merge);
      const index = objectSlot >= 0 ? objectSlot : slots.findIndex((_, slot) => free(slot) && (language === "ts" || /^(params|query|options|filters?|kwargs)$/i.test(params[slot]!.name)));
      if (index >= 0) slots[index]!.merge = "query";
    }
  }
  if (language === "py" && body && body.kind !== "params" && hasBody) {
    // A Python body dict passed positionally stays positional.
  }
  const args: ArgPlan[] = slots.map((slot, index): ArgPlan => {
    if (slot.keywords.length === 1 && language === "py") {
      const only = slot.keywords[0]!;
      return { kind: "keyword", name: only.name, value: only.value };
    }
    if (slot.hole && !Object.keys(slot.fromPath).length && !slot.merge) return { kind: "pathParam", name: slot.hole };
    if (Object.keys(slot.fromPath).length || slot.at) {
      return {
        kind: "object",
        fromPath: slot.fromPath,
        ...(slot.merge ? { merge: slot.merge } : {}),
        ...(slot.renames ? { renames: slot.renames } : {}),
        ...(slot.at ? { at: slot.at } : {}),
      };
    }
    if (slot.merge === "body") return { kind: "body", renames: slot.renames ?? {} };
    if (slot.merge === "query") return { kind: "query" };
    void index;
    return { kind: "omit" };
  });
  while (args.length && args[args.length - 1]!.kind === "omit") args.pop();
  // Python declares its defaults, so a required parameter with nothing to pass is a TypeError at
  // run time. Leave the call unplanned instead: the row shows in coverage.unplanned and the adapter
  // method says why. (Compiled JavaScript marks no parameter optional, so this holds for Python only.)
  if (language === "py") {
    const unfilled = params.some((param, index) => !param.optional && !param.rest && (args[index] === undefined || args[index]!.kind === "omit"));
    if (unfilled) return undefined;
  }
  return {
    target: method.path,
    ...(method.isStatic ? { isStatic: true } : {}),
    ...(method.isAsync ? { isAsync: true } : {}),
    args,
  };
}
