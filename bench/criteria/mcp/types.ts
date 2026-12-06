// mcp section 4.4, types and schemas: T1 (input schemas keep every constraint the spec declares), T2
// (outputSchema plus conforming structuredContent, documented fields only), T3 (arguments checked
// before any request), T4 (a typed catalog for code or search mode; not-applicable to a kit with no code mode).
import { parse } from "yaml";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec } from "./regen.js";
import { ref } from "./refs.js";
import { codeModeOf } from "./safety.js";
import { noServer } from "./shape.js";
import type { Script } from "../../../src/wirekit/index.js";
import { anyRequestScript, argsWithExtra, helpText, isMetaTool, listedWrites, searchOption, modelVisible, operationSurface, resultJson, resultText, routeFor, schemaProblems, unboundNote, valueKeys, withMcp, type JsonSchema, type McpTool } from "./support.js";

const CONSTRAINTS = ["enum", "format", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern", "default", "minItems", "maxItems"] as const;

interface Declared {
  where: string;
  keyword: string;
}

/** Constraints the spec declares on an operation's parameters and top-level body properties. */
function specConstraints(doc: Record<string, any>, method: string, path: string): Array<Declared & { name: string; location: "param" | "body" }> {
  const resolve = (node: any): any => (node && typeof node.$ref === "string" ? node.$ref.split("/").slice(1).reduce((acc: any, key: string) => acc?.[key], doc) : node);
  const item = doc.paths?.[path];
  const op = item?.[method.toLowerCase()];
  if (!op) return [];
  const out: Array<Declared & { name: string; location: "param" | "body" }> = [];
  for (const raw of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
    const param = resolve(raw);
    const schema = resolve(param?.schema) ?? {};
    for (const keyword of CONSTRAINTS) if (schema[keyword] !== undefined) out.push({ name: param.name, location: "param", where: `${param.name}`, keyword });
  }
  const content = resolve(op.requestBody)?.content ?? {};
  const body = resolve((Object.values(content)[0] as any)?.schema);
  for (const [name, raw] of Object.entries(resolve(body)?.properties ?? {})) {
    const schema = resolve(raw) ?? {};
    for (const keyword of CONSTRAINTS) if (schema[keyword] !== undefined) out.push({ name, location: "body", where: `body.${name}`, keyword });
  }
  return out;
}

function propertyOf(tool: McpTool, constraint: { name: string; location: "param" | "body" }): JsonSchema | undefined {
  const props = tool.inputSchema?.properties ?? {};
  if (constraint.location === "param") return props[constraint.name];
  const body = props.body;
  return body?.properties?.[constraint.name] ?? props[constraint.name];
}

function refsResolve(schema: JsonSchema | undefined, root: JsonSchema | undefined, depth = 0): string[] {
  if (!schema || depth > 20 || typeof schema !== "object") return [];
  const out: string[] = [];
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.replace(/^#\/(\$defs|definitions)\//, "");
    if (!root?.$defs?.[name] && !root?.definitions?.[name]) out.push(schema.$ref);
  }
  for (const value of Object.values(schema)) {
    if (value && typeof value === "object") {
      if (Array.isArray(value)) for (const item of value) out.push(...refsResolve(item as JsonSchema, root, depth + 1));
      else out.push(...refsResolve(value as JsonSchema, root, depth + 1));
    }
  }
  return out;
}

export const t1 = defineCriterion({
  id: "mcp/T1",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("pkg/github/__toolsnaps__/list_issues.snap", undefined, "perPage minimum 1 maximum 100"), ref.spec("seps/2106-json-schema-2020-12.mdx", undefined, "2020-12 keywords")],
  applies: noServer,
  async run(ctx) {
    const surface = await operationSurface(ctx);
    if (!surface || !surface.byKey.size) return ctx.unknown("no per-operation tools were reached to read their schemas");
    const spec = kitSpec(ctx.subject.root);
    const doc = spec ? ((spec.json ? JSON.parse(spec.text) : parse(spec.text)) as Record<string, any>) : undefined;
    let declared = 0;
    const dropped: string[] = [];
    const noRequired: string[] = [];
    const open: string[] = [];
    const badRefs: string[] = [];
    for (const [key, tool] of surface.byKey) {
      const [method, path] = key.split("#")[0]!.split(" ");
      const schema = tool.inputSchema;
      if (schema?.additionalProperties !== false) open.push(tool.name);
      badRefs.push(...refsResolve(schema, schema).map((target) => `${tool.name}: ${target}`));
      const pathParams = (path!.match(/\{[^}]+\}/g) ?? []).map((part) => part.slice(1, -1));
      if (pathParams.length && !pathParams.every((name) => (schema?.required ?? []).includes(name))) noRequired.push(tool.name);
      if (!doc) continue;
      for (const constraint of specConstraints(doc, method!, path!)) {
        declared += 1;
        const property = propertyOf(tool, constraint);
        if (!property || property[constraint.keyword] === undefined) dropped.push(`${tool.name} ${constraint.where}.${constraint.keyword}`);
      }
    }
    // v2: the schema checks that need no operation (closed, refs resolve, an object) hold for every tool
    // of the list, not only the bound ones (an exemplar binds a few of its many tools).
    const bound = new Set([...surface.byKey.values()].map((tool) => tool.name));
    const others = surface.tools.filter((tool) => !bound.has(tool.name) && !isMetaTool(tool));
    for (const tool of others) {
      if (tool.inputSchema?.additionalProperties !== false) open.push(tool.name);
      badRefs.push(...refsResolve(tool.inputSchema, tool.inputSchema).map((target) => `${tool.name}: ${target}`));
    }
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${surface.byKey.size} operation tools and ${others.length} other listed tools: the spec declares ${declared} parameter and body constraints, ${dropped.length} are missing from the tool schemas` },
      ...(dropped.length ? [{ kind: "text" as const, summary: `missing: ${dropped.slice(0, 8).join(", ")}` }] : []),
      { kind: "result", summary: `${open.length} schemas without additionalProperties false, ${noRequired.length} without their path parameters as required, ${badRefs.length} unresolvable $ref` },
    ];
    const untyped = [...surface.byKey.values(), ...others].filter((tool) => tool.inputSchema?.type !== "object" || !tool.inputSchema.properties).map((tool) => tool.name);
    if (noRequired.length || badRefs.length || untyped.length) {
      return ctx.fail([noRequired.length ? `${noRequired.length} tools do not require their path parameters (${noRequired.slice(0, 3).join(", ")})` : "", badRefs.length ? `${badRefs.length} $ref do not resolve` : "", untyped.length ? `${untyped.length} tools have no object input schema` : ""].filter(Boolean).join("; "), evidence);
    }
    if (dropped.length || open.length) return ctx.partial([dropped.length ? `${dropped.length} of ${declared} spec constraints dropped (${dropped.slice(0, 3).join(", ")})` : "", open.length ? `${open.length} schemas accept unknown properties` : ""].filter(Boolean).join("; "), evidence);
    return ctx.pass(`every one of ${declared} spec constraints is in the tool schemas, required and additionalProperties false are set, $refs resolve`, evidence);
  },
  redFixtures: [
    {
      id: "required-dropped",
      describe: "the tool schemas lose every required list",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", '\\"required\\":[\\"id', '\\"bench_required\\":[\\"id', "path parameters are no longer required"));
      },
    },
  ],
});

/** The role's ok response with an extra field the API does not document, on every object of the body. */
function withUndocumented(role: RoleBinding): { respond: ReturnType<RoleBinding["ok"]>; field: string } {
  const respond = role.ok();
  const field = "bench_undocumented_7q";
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object") {
      (node as Record<string, unknown>)[field] = "leak";
      for (const value of Object.values(node as Record<string, unknown>)) if (value && typeof value === "object") visit(value);
    }
  };
  if (respond.body && "json" in respond.body) visit(respond.body.json);
  return { respond, field };
}

/** The role's ok response with its first documented string field turned into a number (the API drifted). */
function drifted(role: RoleBinding): { respond: ReturnType<RoleBinding["ok"]>; field?: string } {
  const respond = role.ok();
  if (!respond.body || !("json" in respond.body)) return { respond };
  const body = respond.body.json;
  const target = Array.isArray(body) ? body[0] : body;
  if (!target || typeof target !== "object") return { respond };
  const key = Object.keys(target as Record<string, unknown>).find((name) => typeof (target as Record<string, unknown>)[name] === "string");
  if (key) (target as Record<string, unknown>)[key] = 12345;
  return { respond, ...(key ? { field: key } : {}) };
}

export const t2 = defineCriterion({
  id: "mcp/T2",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("docs/specification/2026-07-28/server/tools.mdx", 500, "outputSchema and structuredContent"), ref.sentry("docs/contributing/tool-responses.md", 223, "structuredContent is the source of truth; no passthrough")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    return withMcp(ctx, {}, async (session) => {
      const tools = await session.tools();
      const withSchema = tools.filter((tool) => tool.outputSchema && typeof tool.outputSchema === "object").length;
      evidence.push({ kind: "result", summary: `${withSchema} of ${tools.length} tools declare outputSchema` });
      const route = await routeFor(ctx, session, role.opKey);
      if (!route) return ctx.unknown(`no tool runs ${role.opKey}`, evidence);
      const schema = route.definition.outputSchema;
      const leak = withUndocumented(role);
      const first = await session.call(route.tool, route.args(role.args), { script: { steps: [{ match: role.match, respond: [leak.respond] }] } });
      if (!first.result || first.result.isError) return ctx.unknown(`the ${role.role} call did not succeed: ${resultText(first.result).slice(0, 160) || first.error?.message}`, evidence);
      const structured = first.result.structuredContent;
      if (withSchema === 0 || !structured) return ctx.fail(`${withSchema === 0 ? "no tool declares outputSchema" : ""}${withSchema === 0 && !structured ? " and " : ""}${!structured ? `${route.tool} returns no structuredContent` : ""}`, evidence);
      const problems = schemaProblems(schema, structured);
      let textMatches = false;
      try {
        textMatches = JSON.stringify(JSON.parse(resultText(first.result))) === JSON.stringify(structured);
      } catch {
        textMatches = false;
      }
      const leaked = valueKeys(structured).has(leak.field) || resultText(first.result).includes(leak.field);
      evidence.push({ kind: "result", summary: `${route.tool}: structuredContent ${problems.length ? `breaks its schema (${problems.slice(0, 2).join("; ")})` : "conforms"}, text ${textMatches ? "equals" : "differs from"} it, undocumented field ${leaked ? "passed through" : "dropped"}` });
      const drift = drifted(role);
      let driftNote = "";
      let driftBroke = false;
      if (drift.field) {
        const second = await session.call(route.tool, route.args(role.args), { script: { steps: [{ match: role.match, respond: [drift.respond] }] } });
        const sc = second.result?.structuredContent;
        driftBroke = Boolean(sc && schemaProblems(schema, sc).length);
        driftNote = `with ${drift.field} drifted to a number: ${second.result?.isError ? "isError" : sc ? (driftBroke ? "structuredContent breaks the declared outputSchema" : "structuredContent still conforms") : "text only"}`;
        evidence.push({ kind: "result", summary: driftNote });
      }
      const gaps = [
        ...(withSchema < tools.length ? [`${tools.length - withSchema} tools without outputSchema`] : []),
        ...(problems.length ? ["structuredContent breaks its outputSchema"] : []),
        ...(!textMatches ? ["the text is not the same JSON"] : []),
        ...(leaked ? ["an undocumented upstream field passes through"] : []),
        ...(driftBroke ? ["a drifted response is sent as structuredContent that breaks the schema"] : []),
      ];
      if (gaps.length) return ctx.partial(`outputSchema and structuredContent are there; ${gaps.join("; ")}`, evidence);
      return ctx.pass(`every tool declares outputSchema; structuredContent conforms, equals the text, keeps documented fields only, and drift does not break it`, evidence);
    });
  },
  redFixtures: [
    {
      id: "text-only",
      describe: "results carry text only, no structuredContent",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "return { content: [{ type: \"text\", text: JSON.stringify(structured) }], structuredContent: structured };", "return { content: [{ type: \"text\", text: JSON.stringify(structured) }] };", "drop structuredContent"));
      },
    },
  ],
});

const isStringSchema = (schema: JsonSchema | undefined): boolean => schema?.type === "string" || (Array.isArray(schema?.type) && schema.type.includes("string")) || Boolean(schema?.anyOf?.some((option) => option.type === "string"));

export const t3 = defineCriterion({
  id: "mcp/T3",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("seps/1303-input-validation-errors-as-tool-execution-errors.mdx", undefined, "validation errors are tool errors"), ref.github("docs/typed-tool-schemas.md", undefined, "inventory validates before the handler")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    // v2: an exemplar binds few roles; the row asks only what the server does with bad arguments, so a
    // write tool the server lists is used when no create role is bound.
    return ctx.role("create") || ctx.subject.kind === "exemplar" ? true : { na: "the API has no create operation with a body" };
  },
  async run(ctx) {
    const role = ctx.role("create");
    const evidence: EvidenceRef[] = [];
    return withMcp(ctx, {}, async (session) => {
      const cases: Array<{ name: string; args: Record<string, unknown>; field: string }> = [];
      let tool: string;
      let script: Script;
      if (role) {
        const route = await routeFor(ctx, session, role.opKey);
        if (!route) return ctx.unknown(`no tool runs ${role.opKey}`);
        tool = route.tool;
        script = { steps: [{ match: role.match, respond: [role.ok()] }] };
        const surface = route.operationTool ?? (await operationSurface(ctx))?.byKey.get(role.opKey);
        const bodySchema = surface?.inputSchema?.properties?.body;
        const body = (role.args.body ?? {}) as Record<string, unknown>;
        const required = bodySchema?.required ?? [];
        const stringField = Object.keys(bodySchema?.properties ?? {}).find((name) => isStringSchema(bodySchema?.properties?.[name]));
        if (stringField) cases.push({ name: "wrong type", args: route.args({ ...role.args, body: { ...body, [stringField]: 5 } }), field: stringField });
        if (required.length) {
          const missing = { ...body };
          delete missing[required[0]!];
          cases.push({ name: "missing required", args: route.args({ ...role.args, body: missing }), field: required[0]! });
        }
        // v2: an extra property breaks the schema only where the schema says so (additionalProperties false).
        if (surface?.inputSchema?.additionalProperties === false) cases.push({ name: "extra property", args: argsWithExtra(route, role.args, { bench_extra_9k: 1 }), field: "bench_extra_9k" });
        else evidence.push({ kind: "result", summary: `${surface?.name ?? route.tool}'s schema allows extra properties, so the extra-property case is not a violation` });
      } else {
        // An exemplar with no create role: a write tool the server lists, arguments from its schema.
        const tools = await session.tools();
        const target = listedWrites(tools).writes.find((entry) => (entry.tool.inputSchema?.required ?? []).some((name) => isStringSchema(entry.tool.inputSchema?.properties?.[name])));
        if (!target) return ctx.unknown(unboundNote(ctx, "create", `the server lists no write tool with a required string argument bench can build a call for`));
        tool = target.tool.name;
        script = anyRequestScript();
        const schema = target.tool.inputSchema!;
        const required = schema.required ?? [];
        const stringField = required.find((name) => isStringSchema(schema.properties?.[name]))!;
        cases.push({ name: "wrong type", args: { ...target.args, [stringField]: 5 }, field: stringField });
        const missing = { ...target.args };
        delete missing[required[0]!];
        cases.push({ name: "missing required", args: missing, field: required[0]! });
        if (schema.additionalProperties === false) cases.push({ name: "extra property", args: { ...target.args, bench_extra_9k: 1 }, field: "bench_extra_9k" });
        else evidence.push({ kind: "result", summary: `${tool}'s schema allows extra properties, so the extra-property case is not a violation` });
        evidence.push({ kind: "result", summary: `no create role is bound; judged on ${tool}, which the server lists as a write, with arguments from its inputSchema` });
      }
      const failures: string[] = [];
      for (const testCase of cases) {
        const outcome = await session.call(tool, testCase.args, { script });
        const text = modelVisible(outcome);
        const refused = Boolean(outcome.result?.isError) || Boolean(outcome.error);
        const named = text.includes(testCase.field);
        evidence.push({ kind: "wire", summary: `${testCase.name} (${testCase.field}): ${outcome.wire.length} requests, ${refused ? (outcome.error ? `JSON-RPC ${outcome.error.code}` : "isError") : "accepted"}, field ${named ? "named" : "not named"}` });
        if (outcome.wire.length) failures.push(`${testCase.name} reached the API`);
        else if (!refused) failures.push(`${testCase.name} was not refused`);
        else if (outcome.error) failures.push(`${testCase.name} is a JSON-RPC error, not an isError result`);
        else if (!named) failures.push(`${testCase.name} does not name ${testCase.field}`);
      }
      if (!cases.length) return ctx.unknown(`${tool} has no typed required argument to break`, evidence);
      if (failures.some((failure) => failure.endsWith("reached the API") || failure.endsWith("was not refused"))) return ctx.fail(failures.join("; "), evidence);
      if (failures.length) return ctx.partial(failures.join("; "), evidence);
      return ctx.pass(`${cases.length} bad argument sets are refused as isError results naming the field, with no request sent`, evidence);
    });
  },
  redFixtures: [
    {
      id: "no-validation",
      describe: "the server stops checking arguments",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export function validateSchema(schema, value, path, issues) {\n", "export function validateSchema(schema, value, path, issues) {\n    return;\n", "validation is a no-op"));
      },
    },
  ],
});

export const t4 = defineCriterion({
  id: "mcp/T4",
  area: "mcp",
  version: 4,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("src/tools/search.ts", 24, "types and examples in the catalog"), ref.spec("docs/docs/2026-07-28/develop/clients/client-best-practices.mdx", 177, "typed API from schemas")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    // v3: the row's rule starts "In code mode". An exemplar whose bindings declare a server with one
    // tool per operation and no code mode has no such surface (rule 7): not-applicable, where v2 said
    // unknown. An exemplar bound as code mode is run.
    const mode = ctx.subject.manifest?.packages.mcp?.mode as string | undefined;
    if (ctx.subject.kind === "exemplar" && mode !== undefined && mode !== "code") return { na: `the server has no code mode (its bindings declare mode ${mode}: one tool per operation); T4 covers code mode only` };
    // v4: the same for a kit (design-pr7.md 9.2). A kit whose surface manifest declares no code mode and
    // binds no operation in code mode, and that ships no code tool, has no code surface; a kit that still
    // ships code mode is judged as before.
    if (ctx.subject.kind === "kit") {
      const code = codeModeOf(ctx.subject);
      if (!code.ships) return { na: `the kit has no code mode: ${code.why}; T4 covers code mode only` };
    }
    return true;
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    // v2: when the default surface is granular, the code or search surface the server documents is the one judged.
    const surfaceTools = (tools: McpTool[]) => ({
      code: tools.find((tool) => tool.inputSchema?.properties && "code" in tool.inputSchema.properties),
      describe: tools.find((tool) => tool.inputSchema?.properties && "operation" in tool.inputSchema.properties && !isMetaTool(tool) && tool.annotations?.readOnlyHint === true),
    });
    const first = surfaceTools(await withMcp(ctx, {}, (session) => session.tools()));
    const option = first.code || first.describe ? [] : searchOption(await helpText(ctx));
    if (!option) return ctx.unknown("the server has no code or search surface, by default or behind a documented option; T4 covers code mode only", evidence);
    if (option.length) evidence.push({ kind: "result", summary: `judged under ${option.join(" ")}` });
    return withMcp(ctx, { args: option }, async (session) => {
      const tools = await session.tools();
      const { code, describe } = surfaceTools(tools);
      if (!code && !describe) return ctx.fail(`${option.join(" ")} lists no code tool and no operation catalog tool`, evidence);
      const write = ctx.subject.manifest?.operations.find((row) => !row.safe && row.key === (ctx.role("create")?.opKey ?? ""));
      const list = ctx.role("list");
      const gaps: string[] = [];
      if (describe) {
        const opId = (key: string | undefined) => {
          const row = ctx.subject.manifest?.operations.find((candidate) => candidate.key === key);
          return row?.ts?.kind === "ts" ? row.ts.path.join(".") : undefined;
        };
        const probe = async (key: string | undefined): Promise<Record<string, unknown> | undefined> => {
          const id = opId(key);
          if (!id) return undefined;
          const outcome = await session.call(describe.name, { operation: id });
          return resultJson(outcome.result) as Record<string, unknown> | undefined;
        };
        const created = await probe(write?.key);
        if (created) {
          const input = created.inputSchema as JsonSchema | undefined;
          if (!input?.properties) return ctx.fail(`${describe.name} gives no typed input schema for ${opId(write?.key)} (keys ${Object.keys(created).join(", ")})`, evidence);
          if (!input?.required && !input?.properties?.body?.required) gaps.push("no required flags");
          if (!created.outputSchema) gaps.push("no response type");
          if (created.example === undefined) gaps.push("no example");
          const idem = ctx.role("create")?.idempotencyHeader;
          if (idem && !JSON.stringify(input ?? {}).includes(idem)) gaps.push(`header ${idem} is not in the catalog`);
          evidence.push({ kind: "result", summary: `${describe.name} ${opId(write?.key)}: keys ${Object.keys(created).join(", ")}` });
        } else gaps.push(`${describe.name} did not describe the create operation`);
        const listed = await probe(list?.opKey);
        if (list && !listed?.pagination) gaps.push("no pagination helper or note for the list operation");
      }
      if (code && !describe) {
        const text = `${code.description ?? ""}`;
        if (!/required/i.test(text)) gaps.push("the code tool's catalog states no required fields");
        if (!/paginat|cursor|next/i.test(text)) gaps.push("no pagination helpers in the catalog");
      }
      if (gaps.length) return ctx.partial(`a typed catalog exists; ${gaps.join("; ")}`, evidence);
      return ctx.pass("the catalog gives request and response types, required flags, header params, pagination and an example", evidence);
    });
  },
  redFixtures: [
    {
      id: "catalog-loses-types",
      describe: "the describe tool stops returning the input schema",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export function shapeDescription(full, config) {\n", "export function shapeDescription(full, config) {\n    return { operation: full.operation };\n", "the catalog returns only the name"));
      },
    },
    {
      // v4: declaring classic mode does not make a kit not-applicable while it still exports its code-mode module.
      id: "declared-classic-catalog-loses-types",
      describe: "the manifest declares classic mode while the code-mode module still ships, and the describe tool stops returning the input schema",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(
          base,
          editJson("surface-manifest.v2.json", (value) => {
            const manifest = value as { packages: { mcp?: { mode: string } } };
            if (manifest.packages.mcp) manifest.packages.mcp.mode = "classic";
            return manifest;
          }, "the manifest declares classic mode"),
          replaceInFile("dist/mcp-server.mjs", "export function shapeDescription(full, config) {\n", "export function shapeDescription(full, config) {\n    return { operation: full.operation };\n", "the catalog returns only the name"),
        );
      },
    },
  ],
});

export const typeCriteria = [t1, t2, t3, t4];
