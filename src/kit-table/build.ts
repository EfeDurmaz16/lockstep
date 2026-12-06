/**
 * buildKitTable (design-pr7 4.8 and 5.1): the only module that reads both the graph and the model for the agent
 * surfaces, and the only table builder. Every row field is copied from a ClientModel field or is a projection of a
 * graph type; test/kit-table.test.ts checks that field by field. A front never derives a name, an env name, a
 * safety class, a page strategy or an example value: it reads this table.
 *
 * Pure: no file read, no environment.
 */
import type { ClientModel, OperationContract, ResourceNode, Safety } from "../client/model.js";
import { descriptorOf } from "../emit/descriptor.js";
import { examplePurposesOf, exampleIdOf } from "../examples/types.js";
import { arrayOf, objectOf } from "../graph/resolve.js";
import type { ApiGraph, GraphIndex, TypeId, Use } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import {
  KIT_TABLE_FORMAT,
  type ConfirmLevel,
  type ContextRow,
  type GroupRow,
  type IdentityRow,
  type InputRow,
  type KitTable,
  type OperationRow,
  type SdkDescriptorRow,
  type TypeKey,
} from "../kit-runtime/core/row.js";
import { rowRefs } from "../kit-runtime/core/shapes.js";
import { refsOfShape, scalarRow, shapeRows, useRow } from "./shapes.js";

/**
 * How much consent an operation needs before a front sends it (design-pr7 5.3): none for reads and writes, the
 * typed last path segment for a destructive call on a whole collection, a yes for money and other destructive calls.
 */
export function confirmLevel(contract: Pick<OperationContract, "safety" | "route"> & { readonly fields?: OperationContract["fields"]; readonly body?: OperationContract["body"] }): ConfirmLevel {
  const safety: Safety["class"] = contract.safety.class;
  if (safety === "read" || safety === "write") return "none";
  // A typed name only when the call acts on a whole collection: no path parameter and no required input that names
  // what it acts on. GitHub's POST /credentials/revoke and Adyen's POST /cancels name their items in a required body.
  const narrowed = contract.body?.required === true || (contract.fields ?? []).some((field) => field.required && field.in !== "header" && field.in !== "cookie");
  if (safety === "destructive" && !/\{[^}]+\}/.test(contract.route.path) && !narrowed) return "typed";
  return "yes";
}

/** The longest an MCP tool title may be. */
export const TOOL_TITLE_MAX = 80;

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A title of at most `max` characters, cut at a word when it must be cut. */
function capped(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 3);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/**
 * The MCP title of every operation, unique and at most 80 characters: the first sentence of the summary, else
 * the canonical name in words. A title already taken gets " (2)", " (3)" and so on. The one title rule
 * (stage M1's describe.ts reads the table, it does not title tools again).
 */
export function toolTitles(contracts: Iterable<OperationContract>): Map<OperationKey, string> {
  const taken = new Set<string>();
  const out = new Map<OperationKey, string>();
  for (const contract of contracts) {
    const summary = contract.prose.summary ? oneLine(contract.prose.summary).replace(/\.$/, "") : "";
    const words = oneLine([...contract.resource, ...contract.canonical.verb].join(" ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")).toLowerCase();
    const base = capped(summary || (words ? words.charAt(0).toUpperCase() + words.slice(1) : contract.key), TOOL_TITLE_MAX);
    let title = base;
    for (let n = 2; taken.has(title.toLowerCase()); n += 1) title = `${capped(base, TOOL_TITLE_MAX - ` (${n})`.length)} (${n})`;
    taken.add(title.toLowerCase());
    out.set(contract.key, title);
  }
  return out;
}

/** Column names a table view of a list or get shows, in the order the CLI renders them (the rule, not the code, of src/cli-kit/model.ts). */
const COLUMN_GROUPS: readonly (readonly string[])[] = [["id"], ["name", "title"], ["status", "state"], ["amount"], ["created", "created_at"]];
const MAX_COLUMNS = 6;

function itemUse(contract: OperationContract, index: GraphIndex): Use | undefined {
  if (contract.kind === "list") {
    if (contract.page?.item) return contract.page.item;
    return contract.response.kind === "json" ? arrayOf(contract.response.type, index)?.items : undefined;
  }
  if (contract.kind === "get" && contract.response.kind === "json") return contract.response.type;
  return undefined;
}

function columnsOf(contract: OperationContract, index: GraphIndex): string[] | undefined {
  const item = itemUse(contract, index);
  const fields = item ? objectOf(item, index)?.fields : undefined;
  if (!fields?.length) return undefined;
  const wires = new Set(fields.map((field) => field.wire));
  const out: string[] = [];
  for (const group of COLUMN_GROUPS) {
    const found = group.find((name) => wires.has(name));
    if (found) out.push(found);
    if (out.length === MAX_COLUMNS) break;
  }
  return out.length ? out : undefined;
}

/** The largest value the page-size input takes, when its type says so. */
function maxOf(use: Use | undefined, index: GraphIndex): number | undefined {
  if (!use) return undefined;
  const resolved = index.resolve(use);
  const scalar = resolved.scalar ?? (resolved.decl?.shape.kind === "scalar" ? resolved.decl.shape.scalar : undefined);
  return scalar && (scalar.kind === "integer" || scalar.kind === "number") ? scalar.constraints?.maximum : undefined;
}

function identityRow(model: ClientModel, graph: ApiGraph): IdentityRow {
  const identity = model.identity;
  const fallback = [...model.operations.values()].find((contract) => contract.auth.fallback)?.auth.fallback;
  return {
    product: identity.product,
    slug: identity.slug,
    version: identity.version,
    apiVersion: graph.api.version,
    baseUrl: graph.api.baseUrl,
    envPrefix: identity.envPrefix,
    credentialEnv: identity.credentialEnv,
    extraCredentialEnv: { ...identity.extraCredentialEnv },
    baseUrlEnv: identity.baseUrlEnv,
    cliEnv: { ...identity.cliEnv },
    bins: { ...identity.bins },
    userAgent: { cli: identity.userAgent.cli, mcp: identity.userAgent.mcp },
    auth: fallback ? { fallback: { placement: fallback.placement, env: fallback.env } } : {},
    servers: graph.api.servers.map((server) => ({
      url: server.url,
      ...(server.description ? { name: server.description } : {}),
      // The server clients default to is production, unless its description says it is a sandbox or a test host.
      ...(server.url === graph.api.baseUrl && !/sandbox|\btest/i.test(server.description ?? "") ? { production: true as const } : {}),
    })),
  };
}

function contextRows(model: ClientModel): ContextRow[] {
  return model.context.map((param) => ({
    name: param.name,
    flag: param.flag,
    env: param.env,
    type: scalarRow(param.scalar),
    ...(param.doc !== undefined ? { doc: param.doc } : {}),
  }));
}

/** The resource tree depth first, [0] the root; a group with no operation at or below it is left out. */
function groupRows(root: ResourceNode): GroupRow[] {
  const out: GroupRow[] = [];
  const hasOperations = (node: ResourceNode): boolean => node.operations.length > 0 || node.children.some(hasOperations);
  const pathOf = (node: ResourceNode): string[] => [...(node.symbols.cli?.path ?? node.path)];
  const visit = (node: ResourceNode): void => {
    const kept = node.children.filter(hasOperations);
    out.push({
      path: pathOf(node),
      ...(node.doc ? { summary: node.doc } : {}),
      children: kept.map((child) => pathOf(child).at(-1) ?? child.segment),
      operations: [...node.operations],
    });
    kept.forEach(visit);
  };
  visit(root);
  return out;
}

function operationRow(
  contract: OperationContract,
  model: ClientModel,
  graph: ApiGraph,
  index: GraphIndex,
  titles: ReadonlyMap<OperationKey, string>,
  contextOf: ReadonlyMap<OperationKey, ReadonlyMap<string, string>>,
): OperationRow {
  const node = index.op(contract.key);
  const positions = new Map(contract.cli.subject.map((id, at) => [id, at] as const));
  const filled = contextOf.get(contract.key);
  const inputs = contract.fields.map((field): InputRow => {
    const cliName = field.symbols.cli?.name;
    const position = positions.get(field.id);
    return {
      id: field.id,
      in: field.in,
      wire: field.wire,
      type: useRow(field.type),
      required: field.required,
      ...(field.style ? { style: { style: field.style.style, explode: field.style.explode } } : {}),
      ...(field.role ? { role: field.role } : {}),
      ...(field.default !== undefined ? { default: field.default } : {}),
      ...(field.doc !== undefined ? { doc: field.doc } : {}),
      ...(field.deprecated !== undefined ? { deprecated: field.deprecated } : {}),
      ...(field.in === "body" ? { bodyPath: field.id === "body" ? [] : [field.wire] } : {}),
      ...(position === undefined && cliName ? { flag: `--${cliName}` } : {}),
      ...(position !== undefined ? { position } : {}),
      // The MCP host sends path, query, header and cookie values by their tool property, and the body as `body`.
      arg: field.symbols.mcp?.name ?? (field.in === "body" ? "body" : field.wire),
      ...(filled?.get(field.id) ? { context: filled.get(field.id)! } : {}),
    };
  });
  const fieldIds = new Set(contract.fields.map((field) => field.id));
  const limitSlot = contract.page?.limit;
  const limitId = limitSlot ? `${limitSlot.in === "graphqlVariable" ? "body" : limitSlot.in}:${limitSlot.name}` : undefined;
  const limitField = limitId && fieldIds.has(limitId) ? contract.fields.find((field) => field.id === limitId) : undefined;
  const response = contract.response;
  // A success the spec declares with no content, under a status other than 200 (GitHub's 202 "still processing"),
  // answers nothing: the row is empty, so every surface reads `{result: null, status}`. A 200 with no content stays
  // the plan's read of unknown (DECISIONS: a GET with no declared content is a read of unknown).
  const answersNothing = response.kind === "json" && node.success?.empty === true && node.success.status !== 200;
  const scopes = node.auth.requirements.map((requirement) => requirement.schemes.flatMap((scheme) => scheme.scopes));
  const links = model.links.get(contract.key);
  // Assigned, not cast: the descriptor PR 6 emits must fit the row's structural copy of it.
  const descriptor: SdkDescriptorRow = descriptorOf(contract, graph, { index, target: "ts", transport: model.transport });
  const idempotencyField = contract.fields.find((field) => field.role === "idempotency-key")?.id;
  const maxPageSize = maxOf(limitField?.type, index);
  const toolset = contract.resource[0] ?? "";
  // The surface manifest's docs.resource (src/client/manifest.ts): the first segment of a docs path of two or more.
  const docsPath = contract.names.docs?.path;
  const resource = docsPath && docsPath.length >= 2 ? docsPath[0] : undefined;
  return {
    key: contract.key,
    ...(contract.operationId !== undefined ? { operationId: contract.operationId } : {}),
    method: contract.route.method,
    path: contract.route.path,
    kind: contract.kind,
    sdk: {
      ...(contract.names.ts ? { path: [...contract.names.ts.path] } : {}),
      ...(contract.page?.symbols.ts ? { pager: [...contract.page.symbols.ts.path] } : {}),
      descriptor,
    },
    inputs,
    ...(contract.dispatch
      ? { dispatch: { ...(contract.dispatch.query ? { query: { ...contract.dispatch.query } } : {}), ...(contract.dispatch.headers ? { headers: { ...contract.dispatch.headers } } : {}) } }
      : {}),
    ...(contract.body ? { body: { encoding: contract.body.encoding, required: contract.body.required, type: useRow(contract.body.type), mode: contract.body.mode } } : {}),
    response: {
      kind: answersNothing ? "empty" : response.kind,
      ...(!answersNothing && (response.kind === "json" || response.kind === "jsonOrSse") ? { type: useRow(response.type) } : {}),
      ...((response.kind === "sse" || response.kind === "jsonOrSse") && response.event ? { event: useRow(response.event) } : {}),
      ...(response.kind === "bytes" && response.media !== undefined ? { media: response.media } : {}),
      ...(response.kind === "jsonOrSse" ? { flag: { in: response.flag.in, name: response.flag.name } } : {}),
      ...(contract.page ? { itemsPath: [...contract.page.itemsPath] } : {}),
      ...(contract.page?.item ? { item: useRow(contract.page.item) } : {}),
      ...(contract.successStatus !== undefined ? { status: contract.successStatus } : {}),
    },
    ...(contract.page
      ? { page: { kind: contract.page.scheme.kind, ...(limitField ? { limit: limitField.id } : {}), ...(maxPageSize !== undefined ? { maxPageSize } : {}) } }
      : {}),
    safety: { class: contract.safety.class, reason: contract.safety.reason, confirm: confirmLevel(contract) },
    retry: { class: contract.retry.class, statuses: [...contract.retry.statuses], respectRetryAfter: contract.retry.respectRetryAfter },
    idempotency: {
      ...(contract.idempotency.header !== undefined ? { header: contract.idempotency.header } : {}),
      ...(idempotencyField ? { field: idempotencyField } : {}),
      mint: contract.idempotency.mint,
    },
    auth: { required: contract.auth.required, ...(scopes.some((group) => group.length > 0) ? { scopes } : {}) },
    errors: contract.errors.map((error) => {
      const errorType = error.errorType ? graph.errorTypes.get(error.errorType) : undefined;
      return {
        status: error.status,
        ...(errorType?.code ? { code: [...errorType.code.value] } : {}),
        ...(errorType?.message ? { message: [...errorType.message.value] } : {}),
        ...(errorType?.param ? { param: [...errorType.param.value] } : {}),
      };
    }),
    cli: {
      path: [...contract.cli.group, contract.cli.command].filter((segment) => segment !== ""),
      ...(contract.names.cli?.aliases?.length ? { aliases: contract.names.cli.aliases.map((alias) => [...alias]) } : {}),
      ...((() => {
        const columns = columnsOf(contract, index);
        return columns ? { columns } : {};
      })()),
    },
    mcp: {
      tool: contract.mcp.tool,
      title: titles.get(contract.key) ?? contract.key,
      toolset,
      ...(resource !== undefined && resource !== toolset ? { resource } : {}),
      ...(contract.names.mcp?.aliases?.length ? { aliases: contract.names.mcp.aliases.map((alias) => alias.at(-1) ?? "").filter((alias) => alias !== "") } : {}),
    },
    docs: { anchor: contract.docs.anchor, page: [...contract.docs.page] },
    prose: { ...contract.prose },
    ...(contract.deprecation ? { deprecated: { ...contract.deprecation } } : {}),
    ...(links && (links.list || links.get || links.parent || links.feeds.length)
      ? {
        links: {
          ...(links.list ? { list: links.list } : {}),
          ...(links.get ? { get: links.get } : {}),
          ...(links.parent ? { parent: links.parent } : {}),
          ...(links.feeds.length ? { feeds: links.feeds.map((feed) => ({ input: feed.field, from: feed.from, itemPath: [...feed.itemPath] })) } : {}),
        },
      }
      : {}),
    examples: examplePurposesOf(contract).map((purpose) => exampleIdOf(contract, purpose)),
  };
}

/** Every type a row names, so the table's types are closed under reference (the kit runtime's rule). */
export { rowRefs };

/** The kit table of one model. `graph` and `index` are the ones the model was planned from. */
export function buildKitTable(graph: ApiGraph, index: GraphIndex, model: ClientModel): KitTable {
  const contracts = [...model.operations.values()];
  const titles = toolTitles(contracts);
  const contextOf = new Map<OperationKey, Map<string, string>>();
  for (const param of model.context) {
    for (const [key, field] of param.fields) {
      const forKey = contextOf.get(key) ?? new Map<string, string>();
      if (!forKey.has(field)) forKey.set(field, param.name);
      contextOf.set(key, forKey);
    }
  }
  const operations = contracts.map((contract) => operationRow(contract, model, graph, index, titles, contextOf));
  const roots = new Set<TypeId>();
  for (const row of operations) for (const ref of rowRefs(row)) roots.add(ref as TypeId);
  const types = shapeRows(index, roots, (id) => model.types.get(id)?.names.ts?.name);
  return {
    format: KIT_TABLE_FORMAT,
    graph: model.graph,
    identity: identityRow(model, graph),
    context: contextRows(model),
    groups: groupRows(model.resources),
    operations,
    types,
    goldenPath: [...model.goldenPath],
  };
}

/** Every type key a table row reaches through other rows, for a closure check outside this module. */
export function reachableTypes(table: Pick<KitTable, "types">, roots: Iterable<TypeKey>): Set<TypeKey> {
  const byId = new Map(table.types.map((row) => [row.id, row] as const));
  const seen = new Set<TypeKey>();
  const stack = [...roots];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byId.get(id);
    if (row) stack.push(...refsOfShape(row.shape));
  }
  return seen;
}
