import {
  identityPathParam,
  operationRef,
  pathParamNames,
  type ApiIR,
  type Operation,
  type Resource,
  type Schema,
} from "./ir.js";
import type { Scenario, ScenarioDoc, ScenarioStep } from "./scenario.js";
import { asObject, carriesIdentity, createdIdPath, declaredArg, itemIdPath, listItemsPath, resolveSchema, schemaRisk } from "./schema.js";
import { stringify as stringifyYaml } from "yaml";

export interface ProposedScenario extends Scenario {
  rank: number;
  needsHuman: string[];
  reason: string;
  atoms: string[];
}

export interface ProposalCoverage {
  scenarios: number;
  resourcesCovered: number;
  resourcesTotal: number;
  operationsCovered: number;
  operationsTotal: number;
  kinds: Record<string, number>;
  features: Record<string, number>;
  needsHuman: number;
  destructive: number;
  runnable: number;
}

const SKIP_RESOURCE = /^(health|ready|live|openapi|well-known)$/i;
const CORE_RESOURCE = /^(customers?|users?|orders?|products?|payments?|subscriptions?|invoices?|checkouts?|organizations?|orgs?|accounts?)$/i;
const PAGE_QUERY = new Set(["cursor", "page", "offset", "starting_after", "limit", "per_page", "page_size", "pageSize"]);

function isProbe(op: Operation): boolean {
  return /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
}

function opsByKind(resource: Resource, kind: Operation["kind"]): Operation[] {
  return resource.operations.filter((op) => op.kind === kind);
}

function lifecycleCreate(operations: Operation[], get: Operation | undefined): Operation | undefined {
  const creates = operations.filter((op) => op.kind === "create");
  if (!get) return creates[0];
  return creates.find((create) =>
    get.path.startsWith(`${create.path.replace(/\/$/, "")}/{`) &&
    pathParamNames(create).every((name) => pathParamNames(get).includes(name)),
  ) ?? creates[0];
}

function lifecycleUpdate(operations: Operation[], get: Operation | undefined): Operation | undefined {
  const updates = operations.filter((op) => op.kind === "update");
  return (get ? updates.find((update) => update.path === get.path) : undefined) ?? updates[0];
}

function pathArg(param: { name: string; schema: Schema; example?: unknown; default?: unknown }): unknown {
  const declared = declaredArg(param);
  if (declared !== undefined) return declared;
  const scalar = param.schema.kind === "union"
    ? param.schema.variants.find((variant) =>
        variant.kind === "string" || variant.kind === "integer" || variant.kind === "number" || variant.kind === "boolean",
      )
    : param.schema;
  if (scalar?.kind === "integer" || scalar?.kind === "number") return 1;
  if (scalar?.kind === "boolean") return true;
  return `${param.name}_1`;
}

function isTodoArg(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("TODO_");
}

function todoArgs(op: Operation): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const param of op.pathParams) args[param.name] = pathArg(param);
  return args;
}

function retrieveArgs(op: Operation, idBinding: string): Record<string, unknown> {
  const idField = identityPathParam(op) ?? "id";
  return { ...todoArgs(op), [idField]: idBinding };
}

function schemaAtPath(schema: Schema, path: string, schemas: Record<string, Schema>): Schema | undefined {
  let current: Schema | undefined = schema;
  for (const segment of path.replace(/^\$\./, "").split(".")) {
    if (!current) return undefined;
    current = asObject(current, schemas)?.properties[segment];
  }
  return current;
}

function lifecycleIdPath(resource: Resource, create: Operation, get: Operation, ir: ApiIR): string {
  const base = createdIdPath(create.success, ir.schemas);
  const idObject = schemaAtPath(create.success, base, ir.schemas);
  const properties = idObject ? asObject(idObject, ir.schemas)?.properties : undefined;
  if (!properties) return base;
  const pathName = identityPathParam(get);
  const candidates = [
    pathName,
    pathName ? `${pathName}_id` : undefined,
    `${resource.singular}_id`,
  ].filter((name): name is string => Boolean(name));
  const nested = candidates.find((name) => properties[name]);
  return nested ? `${base}.${nested}` : base;
}

function todoBody(op: Operation): unknown {
  if (op.method === "get") return undefined;
  // bodyRequired answers "must the caller supply a body", not "should we send
  // one": a synthesized scenario exercises the body whenever the op models one.
  if (!op.body) return undefined;
  if (op.body.kind === "object") {
    const body: Record<string, unknown> = {};
    for (const key of op.body.required) body[key] = `TODO_${key}`;
    return body;
  }
  return { TODO: "request body" };
}

function needsFrom(op: Operation, extra: string[] = []): string[] {
  const needs = [
    ...op.pathParams.filter((param) => isTodoArg(pathArg(param))).map((param) => `path.${param.name}`),
    ...(todoBody(op) !== undefined ? ["body"] : []),
    ...extra,
  ];
  return [...new Set(needs)];
}

function listItemsPathOf(list: Operation, ir: ApiIR): string {
  return list.pagination?.itemsPath ?? listItemsPath(list.success, ir.schemas);
}

/** The response of a param-free GET whose success schema is the record itself is one
 *  record, not a page of them. The reference server answers it that way, so the capture
 *  that reads an id back out of it addresses the record, not row zero. */
function servesOneRecord(list: Operation, ir: ApiIR): boolean {
  return listItemsPathOf(list, ir) === "$" && carriesIdentity(list.success, ir.schemas);
}

function listItemProperties(list: Operation, ir: ApiIR): Record<string, Schema> | undefined {
  const itemsPath = listItemsPathOf(list, ir);
  const resolved = resolveSchema(list.success, ir.schemas);
  if (itemsPath === "$") {
    if (servesOneRecord(list, ir)) return asObject(resolved, ir.schemas)?.properties;
    if (resolved.kind !== "array") return undefined;
    return asObject(resolved.items, ir.schemas)?.properties;
  }
  const object = asObject(resolved, ir.schemas);
  const key = itemsPath.replace(/^\$\./, "").split(".")[0];
  if (!object || !key) return undefined;
  const field = object.properties[key];
  if (!field) return undefined;
  const arr = resolveSchema(field, ir.schemas);
  return arr.kind === "array" ? asObject(arr.items, ir.schemas)?.properties : undefined;
}

function captureIdField(list: Operation, idField: string, ir: ApiIR): string {
  const props = listItemProperties(list, ir);
  if (!props) return idField;
  if (props[idField]) return idField;
  if (props.id) return "id";
  if (props.name) return "name";
  return idField;
}

function capturePath(list: Operation, field: string, ir: ApiIR): string {
  return servesOneRecord(list, ir) ? `$.${field}` : itemIdPath(listItemsPathOf(list, ir), field);
}

function fromListCapturePath(list: Operation, idField: string, ir: ApiIR): string {
  return capturePath(list, captureIdField(list, idField, ir), ir);
}

function schemaAtoms(op: Operation, ir: ApiIR): string[] {
  const risk = schemaRisk(op.success, ir.schemas) + (op.body ? schemaRisk(op.body, ir.schemas) : 0);
  const atoms = [`op:${operationRef(ir, op)}`, `kind:${op.kind}`];
  if (risk >= 3) atoms.push("schema:complex");
  if (op.deprecated) atoms.push("deprecated");
  return atoms;
}

function candidate(
  partial: Omit<ProposedScenario, "atoms"> & { atoms?: string[] },
): ProposedScenario {
  return { atoms: [], ...partial };
}

function candidatesFrom(ir: ApiIR): ProposedScenario[] {
  const out: ProposedScenario[] = [];

  if (ir.auth !== "none") {
    const list = ir.resources
      .flatMap((resource) => opsByKind(resource, "list"))
      .find((op) => !isProbe(op) && !op.pathParams.length);
    if (list) {
      out.push(candidate({
        name: "unauthorized-list",
        description: "Missing bearer should fail on HTTP and on every published client.",
        auth: false,
        rank: 10,
        needsHuman: [],
        reason: "authentication",
        atoms: ["feature:auth", `resource:${resourceOf(ir, list)}`, "kind:list"],
        steps: [{ operation: operationRef(ir, list), name: "list without token", auth: false }],
      }));
    }
  }

  for (const resource of ir.resources) {
    if (SKIP_RESOURCE.test(resource.name)) continue;
    const list = opsByKind(resource, "list").find((op) => !op.pathParams.length);
    const get = opsByKind(resource, "get")[0];
    const create = lifecycleCreate(resource.operations, get);
    const update = lifecycleUpdate(resource.operations, get);
    const del = opsByKind(resource, "delete")[0];
    const action = opsByKind(resource, "action")[0];
    const core = CORE_RESOURCE.test(resource.name) ? 1 : 0;

    if (list) {
      out.push(candidate({
        name: `list-${resource.name}`,
        rank: 20 - core,
        needsHuman: [],
        reason: "list",
        ignore: ["id", "created_at"],
        atoms: [`resource:${resource.name}`, ...schemaAtoms(list, ir), "feature:list"],
        steps: [{ operation: operationRef(ir, list), name: `list ${resource.name}` }],
      }));

      if (list.pagination) {
        out.push(paginationScenario(resource, list, core, operationRef(ir, list)));
      }

      const filter = list.queryParams.find((param) => !PAGE_QUERY.has(param.name));
      if (filter) {
        out.push(candidate({
          name: `filter-${resource.name}`,
          rank: 22,
          needsHuman: [`query.${filter.name}`],
          reason: "filtering",
          atoms: [`resource:${resource.name}`, "feature:filter", `kind:list`],
          steps: [
            {
              operation: operationRef(ir, list),
              name: `filter ${resource.name} by ${filter.name}`,
              query: { [filter.name]: `TODO_${filter.name}` },
            },
          ],
        }));
      }

      if (get && get.pathParams.length) {
        const idField = identityPathParam(get) ?? "id";
        const props = listItemProperties(list, ir) ?? {};
        const extras = get.pathParams.filter((param) => param.name !== idField);
        const extrasMissing = extras.filter((param) => !props[param.name]);
        if (!extrasMissing.length) {
          const capture: Record<string, string> = {
            [`${resource.singular}_id`]: fromListCapturePath(list, idField, ir),
          };
          const args: Record<string, unknown> = { [idField]: `$${resource.singular}_id` };
          for (const param of extras) {
            const binding = `${resource.singular}_${param.name}`;
            capture[binding] = capturePath(list, param.name, ir);
            args[param.name] = `$${binding}`;
          }
          out.push(candidate({
            name: `get-${resource.singular}-from-list`,
            rank: 28 - core,
            needsHuman: [],
            reason: "retrieve",
            atoms: [`resource:${resource.name}`, "kind:list", "kind:get", "feature:from-list", ...schemaAtoms(get, ir)],
            steps: [
              {
                operation: operationRef(ir, list),
                name: `list ${resource.name} for id`,
                capture,
              },
              {
                operation: operationRef(ir, get),
                name: `get ${resource.singular} from list`,
                args,
              },
            ],
          }));
        }
      }
    }

    if (get && get.errorStatuses.includes(404) && get.pathParams.length === 1) {
      const idField = get.pathParams[0]?.name ?? "id";
      out.push(candidate({
        name: `missing-${resource.singular}`,
        rank: 24,
        needsHuman: [],
        reason: "error",
        atoms: [`resource:${resource.name}`, "kind:get", "feature:error", "status:404"],
        steps: [
          {
            operation: operationRef(ir, get),
            name: `missing ${resource.singular}`,
            args: { [idField]: "00000000-0000-4000-8000-000000000000" },
            expect: { status: 404 },
          },
        ],
      }));
    }

    if (create && get) {
      const capture = lifecycleIdPath(resource, create, get, ir);
      const steps: ScenarioStep[] = [
        {
          operation: operationRef(ir, create),
          name: `create ${resource.singular}`,
          args: todoArgs(create),
          body: todoBody(create),
          capture: { [`${resource.singular}_id`]: capture },
        },
        {
          operation: operationRef(ir, get),
          name: `get created ${resource.singular}`,
          args: retrieveArgs(get, `$${resource.singular}_id`),
        },
      ];
      const atoms = [
        `resource:${resource.name}`,
        "feature:lifecycle",
        ...schemaAtoms(create, ir),
        ...schemaAtoms(get, ir),
      ];
      if (update) {
        steps.push({
          operation: operationRef(ir, update),
          name: `update ${resource.singular}`,
          args: retrieveArgs(update, `$${resource.singular}_id`),
          body: todoBody(update),
        });
        steps.push({
          operation: operationRef(ir, get),
          name: `get updated ${resource.singular}`,
          args: retrieveArgs(get, `$${resource.singular}_id`),
        });
        atoms.push(...schemaAtoms(update, ir));
      }
      out.push(candidate({
        name: `${resource.singular}-lifecycle`,
        rank: 25 - core,
        needsHuman: needsFrom(create),
        reason: "lifecycle",
        ignore: ["id", "created_at", "tracking"],
        atoms,
        steps,
      }));
    } else if (create) {
      out.push(candidate({
        name: `create-${resource.singular}`,
        rank: 30,
        needsHuman: needsFrom(create),
        reason: "create",
        ignore: ["id", "created_at", "tracking"],
        atoms: [`resource:${resource.name}`, ...schemaAtoms(create, ir)],
        steps: [
          {
            operation: operationRef(ir, create),
            name: `create ${resource.singular}`,
            args: todoArgs(create),
            body: todoBody(create),
            capture: { [`${resource.singular}_id`]: createdIdPath(create.success, ir.schemas) },
          },
        ],
      }));
    } else if (get) {
      out.push(candidate({
        name: `get-${resource.singular}`,
        rank: 31,
        needsHuman: needsFrom(get),
        reason: "retrieve",
        atoms: [`resource:${resource.name}`, ...schemaAtoms(get, ir)],
        steps: [
          {
            operation: operationRef(ir, get),
            name: `get ${resource.singular}`,
            args: todoArgs(get),
          },
        ],
      }));
    }

    if (update && !create) {
      out.push(candidate({
        name: `update-${resource.singular}`,
        rank: 32,
        needsHuman: needsFrom(update),
        reason: "update",
        ignore: ["id", "created_at"],
        atoms: [`resource:${resource.name}`, ...schemaAtoms(update, ir)],
        steps: [
          {
            operation: operationRef(ir, update),
            name: `update ${resource.singular}`,
            args: todoArgs(update),
            body: todoBody(update),
          },
        ],
      }));
    }

    if (action && !isProbe(action)) {
      out.push(candidate({
        name: `action-${resource.name}-${action.id.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`,
        rank: 40,
        needsHuman: needsFrom(action),
        reason: "action",
        atoms: [`resource:${resource.name}`, ...schemaAtoms(action, ir), "feature:action"],
        steps: [
          {
            operation: operationRef(ir, action),
            name: action.summary ?? action.name,
            args: todoArgs(action),
            body: todoBody(action),
          },
        ],
      }));
    }

    if (del) {
      out.push(candidate({
        name: `delete-${resource.singular}`,
        rank: 90,
        needsHuman: [...needsFrom(del), "destructive"],
        reason: "delete",
        atoms: [`resource:${resource.name}`, ...schemaAtoms(del, ir), "feature:destructive"],
        steps: [
          {
            operation: operationRef(ir, del),
            name: `delete ${resource.singular}`,
            args: todoArgs(del),
          },
        ],
      }));
    }
  }

  return out;
}

function paginationScenario(
  resource: Resource,
  list: Operation,
  core: number,
  operation: string,
): ProposedScenario {
  const paging = list.pagination!;
  // Never invent an undeclared `limit` query parameter. The raw compatibility
  // client used to forward it, while the semantic SDK correctly exposes only
  // modeled inputs, which made generated-vs-HTTP checks disagree by construction.
  const limitQuery = paging.limitParam ? { [paging.limitParam]: 2 } : {};
  const pageInput = (
    values: Record<string, string | number | boolean | undefined>,
  ): Pick<ScenarioStep, "body" | "query"> => {
    if (paging.location !== "body") return { query: values };
    const required = todoBody(list);
    const base = required && typeof required === "object" && !Array.isArray(required)
      ? required as Record<string, unknown>
      : {};
    return { body: { ...base, ...values } };
  };
  if (paging.style === "page") {
    return candidate({
      name: `list-${resource.name}-page-2`,
      rank: 21 - core,
      needsHuman: [],
      reason: "pagination",
      ignore: ["id", "created_at"],
      atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
      steps: [
        {
          operation,
          name: `list ${resource.name} page 1`,
          ...pageInput({ ...limitQuery, [paging.param]: 1 }),
          walkPages: 3,
        },
        {
          operation,
          name: `list ${resource.name} page 2`,
          ...pageInput({ ...limitQuery, [paging.param]: 2 }),
        },
      ],
    });
  }
  if (paging.style === "offset") {
    // Page two of an offset API is plain arithmetic, so the scenario never needs a
    // human: the walk step is the pager gate, the second step pins the offset math.
    return candidate({
      name: `list-${resource.name}-page-2`,
      rank: 21 - core,
      needsHuman: [],
      reason: "pagination",
      ignore: ["id", "created_at"],
      atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
      steps: [
        {
          operation,
          name: `list ${resource.name} page 1`,
          ...pageInput(limitQuery),
          walkPages: 3,
        },
        {
          operation,
          name: `list ${resource.name} page 2`,
          ...pageInput({ ...limitQuery, [paging.param]: 2 }),
        },
      ],
    });
  }
  if (!paging.cursorPath) {
    // No declared cursor field means page two cannot be addressed without a human,
    // but the page walk itself reads the cursor off the wire. One runnable walk step
    // beats an unrunnable two-step scenario: check must exercise every pager.
    return candidate({
      name: `list-${resource.name}-page-2`,
      rank: 21 - core,
      needsHuman: [],
      reason: "pagination",
      ignore: ["id", "created_at"],
      atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
      steps: [
        {
          operation,
          name: `list ${resource.name} page 1`,
          ...pageInput(limitQuery),
          walkPages: 3,
        },
      ],
    });
  }
  return candidate({
    name: `list-${resource.name}-page-2`,
    rank: 21 - core,
    needsHuman: [],
    reason: "pagination",
    ignore: ["id", "created_at"],
    atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
    steps: [
      {
        operation,
        name: `list ${resource.name} page 1`,
        ...pageInput(limitQuery),
        capture: { cursor: paging.cursorPath },
        walkPages: 3,
      },
      {
        operation,
        name: `list ${resource.name} page 2`,
        ...pageInput({ ...limitQuery, [paging.param]: "$cursor" }),
      },
    ],
  });
}

function resourceOf(ir: ApiIR, op: Operation): string {
  return ir.resources.find((resource) => resource.operations.includes(op))?.name ?? "api";
}

function novelScore(candidate: ProposedScenario, covered: Set<string>): number {
  const novel = candidate.atoms.filter((atom) => !covered.has(atom)).length;
  const cost = 1 + (candidate.reason === "delete" ? 1.4 : 0) + candidate.needsHuman.length * 0.08;
  const core = candidate.atoms.some((atom) => CORE_RESOURCE.test(atom.replace(/^resource:/, ""))) ? 0.4 : 0;
  const lifecycle = candidate.reason === "lifecycle" ? 0.6 : 0;
  const auth = !covered.has("feature:auth") && candidate.atoms.includes("feature:auth") ? 8 : 0;
  const paging = !covered.has("feature:pagination") && candidate.atoms.includes("feature:pagination") ? 3 : 0;
  const error = !covered.has("feature:error") && candidate.atoms.includes("feature:error") ? 3 : 0;
  return novel / cost + core + lifecycle + auth + paging + error;
}

export function proposeScenarios(ir: ApiIR, limit = 20): ProposedScenario[] {
  const remaining = candidatesFrom(ir);
  const picked: ProposedScenario[] = [];
  const covered = new Set<string>();

  while (picked.length < limit && remaining.length) {
    let best = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < remaining.length; i += 1) {
      const item = remaining[i];
      if (!item) continue;
      const score = novelScore(item, covered);
      const rankBias = (100 - item.rank) / 200;
      const total = score + rankBias;
      if (total > bestScore) {
        bestScore = total;
        best = i;
      }
    }
    const chosen = remaining.splice(best, 1)[0];
    if (!chosen) break;
    const novel = chosen.atoms.filter((atom) => !covered.has(atom));
    if (novel.length === 0 && picked.length > 0 && chosen.reason === "list") continue;
    picked.push(chosen);
    for (const atom of chosen.atoms) covered.add(atom);
  }

  // A page-walk proposal is a gate, not a suggestion. Every pageable resource keeps
  // its pagination scenario whatever the greedy budget chose: a pager that cannot
  // walk pages must not hide behind scenario selection (PR #36 review F1 found eight
  // broken pager sites that no gate ever exercised).
  for (const item of remaining) {
    if (item.reason === "pagination") picked.push(item);
  }

  return picked;
}

export function coverageOf(ir: ApiIR, scenarios: ProposedScenario[]): ProposalCoverage {
  const kinds: Record<string, number> = {};
  const features: Record<string, number> = {};
  const resources = new Set<string>();
  const operations = new Set<string>();
  let needsHuman = 0;
  let destructive = 0;
  let runnable = 0;
  for (const scenario of scenarios) {
    if (scenario.needsHuman.length) needsHuman += 1;
    else runnable += 1;
    if (scenario.reason === "delete") destructive += 1;
    kinds[scenario.reason] = (kinds[scenario.reason] ?? 0) + 1;
    for (const atom of scenario.atoms) {
      if (atom.startsWith("resource:")) resources.add(atom.slice(9));
      if (atom.startsWith("op:")) operations.add(atom.slice(3));
      if (atom.startsWith("feature:")) {
        features[atom.slice(8)] = (features[atom.slice(8)] ?? 0) + 1;
      }
    }
  }
  const realResources = ir.resources.filter((resource) => !SKIP_RESOURCE.test(resource.name)).length;
  return {
    scenarios: scenarios.length,
    resourcesCovered: resources.size,
    resourcesTotal: realResources,
    operationsCovered: operations.size,
    operationsTotal: ir.source.operationCount,
    kinds,
    features,
    needsHuman,
    destructive,
    runnable,
  };
}

export function formatCoverage(coverage: ProposalCoverage): string {
  const kinds = Object.entries(coverage.kinds)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");
  return [
    `proposed ${coverage.scenarios} scenarios`,
    `resources ${coverage.resourcesCovered}/${coverage.resourcesTotal}`,
    `operations ${coverage.operationsCovered}/${coverage.operationsTotal}`,
    kinds,
    `runnable ${coverage.runnable}, needs human ${coverage.needsHuman}, destructive ${coverage.destructive}`,
  ].join("\n");
}

export function proposedYaml(ir: ApiIR, limit = 20): string {
  const scenarios = proposeScenarios(ir, limit);
  const coverage = coverageOf(ir, scenarios);
  const doc: ScenarioDoc & { note?: string } = {
    name: ir.name,
    note: `Proposed from the IR. ${coverage.resourcesCovered}/${coverage.resourcesTotal} resources.${coverage.needsHuman ? " Replace placeholder values." : ""} Review destructive steps.`,
    scenarios: scenarios.map((item) => ({
      name: item.name,
      description: `${item.reason}. ${item.needsHuman.length ? `Needs human: ${item.needsHuman.join(", ")}` : "Runnable if captured ids resolve."}`,
      auth: item.auth,
      ignore: item.ignore,
      steps: item.steps,
    })),
  };
  return stringifyYaml(doc);
}
