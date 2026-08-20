import type { ApiIR, Operation, Resource } from "./ir.js";
import type { Scenario, ScenarioDoc } from "./scenario.js";
import { stringify as stringifyYaml } from "yaml";

export interface ProposedScenario extends Scenario {
  rank: number;
  needsHuman: string[];
  reason: string;
}

const PAGE_QUERY = new Set(["cursor", "page", "offset", "starting_after", "limit"]);

function isProbe(op: Operation): boolean {
  return /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
}

function opsByKind(resource: Resource, kind: Operation["kind"]): Operation[] {
  return resource.operations.filter((op) => op.kind === kind);
}

function todoArgs(op: Operation): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const param of op.pathParams) args[param.name] = `TODO_${param.name}`;
  return args;
}

function todoBody(op: Operation): unknown {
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
    ...op.pathParams.map((param) => `path.${param.name}`),
    ...(op.body ? ["body"] : []),
    ...extra,
  ];
  return [...new Set(needs)];
}

export function proposeScenarios(ir: ApiIR, limit = 20): ProposedScenario[] {
  const out: ProposedScenario[] = [];

  if (ir.auth !== "none") {
    const list = ir.resources
      .flatMap((resource) => opsByKind(resource, "list"))
      .find((op) => !isProbe(op));
    if (list) {
      out.push({
        name: "unauthorized-list",
        description: "Missing bearer should fail on HTTP and on every published client.",
        auth: false,
        rank: 10,
        needsHuman: [],
        reason: "authentication",
        steps: [{ operation: list.id, name: "list without token", auth: false }],
      });
    }
  }

  for (const resource of ir.resources) {
    if (/^(health|ready|live)$/i.test(resource.name)) continue;
    const list = opsByKind(resource, "list")[0];
    const get = opsByKind(resource, "get")[0];
    const create = opsByKind(resource, "create")[0];
    const update = opsByKind(resource, "update")[0];
    const del = opsByKind(resource, "delete")[0];

    if (list && !list.pathParams.length) {
      const page = list.queryParams.find((param) => PAGE_QUERY.has(param.name));
      out.push({
        name: `list-${resource.name}`,
        rank: 20,
        needsHuman: [],
        reason: "list",
        ignore: ["id", "created_at"],
        steps: [{ operation: list.id, name: `list ${resource.name}` }],
      });
      if (page) {
        out.push({
          name: `list-${resource.name}-page-2`,
          rank: 21,
          needsHuman: [`query.${page.name}`],
          reason: "pagination",
          ignore: ["id", "created_at"],
          steps: [
            {
              operation: list.id,
              name: `list ${resource.name} page 1`,
              query: { limit: 2 },
              capture: { cursor: "$.next_cursor" },
            },
            {
              operation: list.id,
              name: `list ${resource.name} page 2`,
              query: { limit: 2, [page.name]: "$cursor" },
            },
          ],
        });
      }
      const filter = list.queryParams.find((param) => !PAGE_QUERY.has(param.name));
      if (filter) {
        out.push({
          name: `filter-${resource.name}`,
          rank: 22,
          needsHuman: [`query.${filter.name}`],
          reason: "filtering",
          steps: [
            {
              operation: list.id,
              name: `filter ${resource.name} by ${filter.name}`,
              query: { [filter.name]: `TODO_${filter.name}` },
            },
          ],
        });
      }
    }

    if (create) {
      out.push({
        name: `create-${resource.singular}`,
        rank: 30,
        needsHuman: needsFrom(create),
        reason: "create",
        ignore: ["id", "created_at", "tracking"],
        steps: [
          {
            operation: create.id,
            name: `create ${resource.singular}`,
            args: todoArgs(create),
            body: todoBody(create),
            capture: { [`${resource.singular}_id`]: "$.id" },
          },
        ],
      });
    }

    if (get) {
      out.push({
        name: `get-${resource.singular}`,
        rank: 31,
        needsHuman: needsFrom(get),
        reason: "retrieve",
        steps: [
          {
            operation: get.id,
            name: `get ${resource.singular}`,
            args: todoArgs(get),
          },
        ],
      });
    }

    if (update) {
      out.push({
        name: `update-${resource.singular}`,
        rank: 32,
        needsHuman: needsFrom(update),
        reason: "update",
        ignore: ["id", "created_at"],
        steps: [
          {
            operation: update.id,
            name: `update ${resource.singular}`,
            args: todoArgs(update),
            body: todoBody(update),
          },
        ],
      });
    }

    if (del) {
      out.push({
        name: `delete-${resource.singular}`,
        rank: 90,
        needsHuman: [...needsFrom(del), "destructive"],
        reason: "delete",
        steps: [
          {
            operation: del.id,
            name: `delete ${resource.singular}`,
            args: todoArgs(del),
          },
        ],
      });
    }
  }

  return diversify(out.sort((a, b) => a.rank - b.rank), limit);
}

const REASON_QUOTA: Record<string, number> = {
  authentication: 1,
  list: 6,
  pagination: 2,
  filtering: 2,
  create: 4,
  retrieve: 4,
  update: 2,
  delete: 1,
};

function diversify(items: ProposedScenario[], limit: number): ProposedScenario[] {
  const buckets = new Map<string, ProposedScenario[]>();
  for (const item of items) {
    const bucket = buckets.get(item.reason) ?? [];
    bucket.push(item);
    buckets.set(item.reason, bucket);
  }
  const out: ProposedScenario[] = [];
  for (const reason of Object.keys(REASON_QUOTA)) {
    const quota = REASON_QUOTA[reason] ?? 0;
    out.push(...(buckets.get(reason) ?? []).slice(0, quota));
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

export function proposedYaml(ir: ApiIR, limit = 20): string {
  const scenarios = proposeScenarios(ir, limit);
  const doc: ScenarioDoc & { note?: string } = {
    name: ir.name,
    note: "Proposed from the IR. Replace TODO_* values. Review destructive steps. Do not run deletes on a shared sandbox without a human.",
    scenarios: scenarios.map((item) => ({
      name: item.name,
      description: `${item.reason}. ${item.needsHuman.length ? `Needs human: ${item.needsHuman.join(", ")}` : "Runnable if the operation has no path args."}`,
      auth: item.auth,
      ignore: item.ignore,
      steps: item.steps,
    })),
  };
  return stringifyYaml(doc);
}
