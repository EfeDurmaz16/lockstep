import { pySdkSource, tsSdkSource } from "./helpers/kit-source.js";
import { manifestOperations, pyProbe, tsProbe, writeKit } from "./helpers/kit-probe.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { formatLock, parseLock, type LockUnitV2 } from "../src/lock/v2.js";
import { generationClientConfig } from "../src/client/plan.js";
import { applyUpgrade } from "../src/upgrade.js";
import { parseNamesConfig } from "../src/client/names/config.js";
import { planNames, type NamesConfig } from "../src/client/names/solve.js";
import { buildNamesReport, formatNamesReport } from "../src/client/names/report.js";

type Route = { id?: string; summary?: string; name?: string };

/** A spec from a route table: `"POST /emails": { id: "emails/send" }`. */
function spec(routes: Record<string, Route>): string {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [key, route] of Object.entries(routes)) {
    const [method, path] = key.split(" ") as [string, string];
    const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({ name: match[1], in: "path", required: true, schema: { type: "string" } }));
    (paths[path] ??= {})[method.toLowerCase()] = {
      ...(route.id ? { operationId: route.id } : {}),
      ...(route.summary ? { summary: route.summary } : {}),
      ...(route.name ? { "x-lockstep-name": route.name } : {}),
      ...(parameters.length ? { parameters } : {}),
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } },
    };
  }
  return JSON.stringify({ openapi: "3.0.3", info: { title: "Naming", version: "1.0.0" }, paths });
}

function names(routes: Record<string, Route>, config?: NamesConfig): Record<string, string> {
  const plan = planNames(parseOpenApi("naming.json", spec(routes)), { config });
  return Object.fromEntries(plan.names.map((row) => [`${row.httpMethod} ${row.path}`, row.name]));
}

const resendPath = resolve("test/fixtures/naming-resend.yaml");
const resend = () => parseOpenApi(resendPath, readFileSync(resendPath, "utf8"));

describe("naming engine: verbs", () => {
  it("keeps the verb the author wrote in the operationId instead of forcing create and delete", () => {
    const got = names({
      "POST /emails": { id: "emails/send" },
      "GET /emails": { id: "emails/list" },
      "DELETE /api-keys/{id}": { id: "api-keys/remove" },
      "POST /suppressions": { id: "suppressions/add" },
    });
    expect(got["POST /emails"]).toBe("emails.send");
    expect(got["DELETE /api-keys/{id}"]).toBe("apiKeys.remove");
    expect(got["POST /suppressions"]).toBe("suppressions.add");
  });

  it("reads a verb off the summary when the operationId only restates the route", () => {
    const got = names({
      "POST /messages": { id: "PostMessages", summary: "Send a message" },
      "POST /widgets": { id: "PostWidgets", summary: "Create a widget" },
    });
    expect(got["POST /messages"]).toBe("messages.send");
    expect(got["POST /widgets"]).toBe("widgets.create");
  });

  it("infers CRUD from the method and the path shape when nothing is authored", () => {
    const got = names({
      "GET /widgets": {},
      "POST /widgets": {},
      "GET /widgets/{id}": {},
      "PATCH /widgets/{id}": {},
      "DELETE /widgets/{id}": {},
      "POST /widgets/{id}/cancel": {},
    });
    expect(Object.values(got).sort()).toEqual(["widgets.cancel", "widgets.create", "widgets.delete", "widgets.get", "widgets.list", "widgets.update"]);
  });

  it("does not call a read verb on a collection get", () => {
    const got = names({ "GET /sections/{id}/tasks": { id: "getTasksForSection" }, "GET /inboxes/{id}/agent": { id: "inboxes/get-agent" }, "GET /inboxes/{id}": { id: "getInbox" } });
    expect(got["GET /sections/{id}/tasks"]).toBe("sections.listTasks");
    expect(got["GET /inboxes/{id}/agent"]).toBe("inboxes.getAgent");
  });

  it("treats a noun leaf that also answers GET as a thing, and a verb leaf as an action", () => {
    const got = names({
      "GET /customers/{id}": {},
      "GET /customers/{id}/cash_balance": {},
      "POST /customers/{id}/cash_balance": {},
      "POST /invoices/{id}/add_lines": {},
      "GET /invoices/{id}": {},
    });
    expect(got["POST /customers/{id}/cash_balance"]).toBe("customers.updateCashBalance");
    expect(got["POST /invoices/{id}/add_lines"]).toBe("invoices.addLines");
  });

  it("lets the author's CRUD verb name a POST to a noun leaf that has no GET beside it", () => {
    // Twilio: CreateMessageFeedback on /Messages/{sid}/Feedback creates feedback; it does not "feedback".
    const got = names({
      "GET /Messages/{sid}": { id: "FetchMessage" },
      "POST /Messages/{sid}/Feedback": { id: "CreateMessageFeedback" },
      "POST /Calls/{sid}/Siprec": { id: "CreateSiprec" },
      "GET /Calls/{sid}": { id: "FetchCall" },
      "POST /files/{id}/uploaded": {},
      "GET /files": {},
    });
    expect(got["POST /Messages/{sid}/Feedback"]).toBe("messages.createFeedback");
    expect(got["POST /Calls/{sid}/Siprec"]).toBe("calls.createSiprec");
    // With no verb from the author the leaf is still the action, as Polar's SDK has it.
    expect(got["POST /files/{id}/uploaded"]).toBe("files.uploaded");
  });

  it("names one add-on in the singular", () => {
    const got = names({
      "GET /Numbers/{sid}/AssignedAddOns": { id: "ListIncomingPhoneNumberAssignedAddOn" },
      "DELETE /Numbers/{sid}/AssignedAddOns/{Sid}": { id: "DeleteIncomingPhoneNumberAssignedAddOn" },
    });
    expect(got["DELETE /Numbers/{sid}/AssignedAddOns/{Sid}"]).toBe("numbers.deleteAssignedAddOn");
  });

  it("spells inferred CRUD verbs with the house vocabulary from names.verbs", () => {
    const got = names({ "GET /widgets/{id}": {}, "DELETE /widgets/{id}": {} }, { verbs: { get: "retrieve", delete: "remove" } });
    expect(got["GET /widgets/{id}"]).toBe("widgets.retrieve");
    expect(got["DELETE /widgets/{id}"]).toBe("widgets.remove");
  });
});

describe("naming engine: resources", () => {
  it("flat: one resource per collection, sub-resources join the method", () => {
    const plan = planNames(resend());
    const got = Object.fromEntries(plan.names.map((row) => [row.operationId, row.name]));
    expect(got["inboxes/reply-thread-email"]).toBe("inboxes.replyThreadEmail");
    expect(got["inboxes/add-thread-labels"]).toBe("inboxes.addThreadLabels");
    expect(got["inboxes/remove-thread-label"]).toBe("inboxes.removeThreadLabel");
    expect(got["webhooks/rotate-signing-secret"]).toBe("webhooks.rotateSigningSecret");
    // Nothing lives on /oauth, so the chain is one resource, as the resend SDK has it.
    expect(got["oauth/list-grants"]).toBe("oauthGrants.list");
  });

  it("nested: the path nests, and one-off singular leaves fold into the parent", () => {
    const plan = planNames(resend(), { config: { nesting: "nested" } });
    const got = Object.fromEntries(plan.names.map((row) => [row.operationId, row.name]));
    expect(got["inboxes/reply-thread-email"]).toBe("inboxes.threads.emails.reply");
    expect(got["emails/list-receiving-attachments"]).toBe("emails.receiving.attachments.list");
    expect(got["webhooks/replay-event"]).toBe("webhooks.events.replay");
    expect(got["webhooks/rotate-signing-secret"]).toBe("webhooks.rotateSigningSecret");
    expect(plan.nodes.get("inboxesThreads")?.children).toContain("inboxesThreadsEmails");
  });

  it("nested: joins the tail past names.maxDepth instead of nesting forever", () => {
    const got = names({ "GET /a/{a}/b/{b}/c/{c}/ds": {}, "GET /a/{a}/b/{b}/c/{c}/ds/{d}": {}, "GET /a": {} }, { nesting: "nested", maxDepth: 2 });
    expect(got["GET /a/{a}/b/{b}/c/{c}/ds"]).toBe("a.bCDs.list");
  });

  it("nested: never needs an accessor named client, which every resource class owns", () => {
    const plan = planNames(
      parseOpenApi("naming.json", spec({ "GET /checkouts": {}, "GET /checkouts/client/{secret}": {}, "PATCH /checkouts/client/{secret}": {} })),
      { config: { nesting: "nested" } },
    );
    expect(plan.names.map((row) => row.name).sort()).toEqual(["checkouts.getClient", "checkouts.list", "checkouts.updateClient"]);
  });

  it("follows the author's operationId scope when it is not where the path starts", () => {
    const got = names({
      "GET /repos/{owner}/{repo}/pulls/{n}/comments": { id: "pulls/list-review-comments" },
      "DELETE /orgs/{org}/actions/secrets/{name}": { id: "actions/delete-org-secret" },
      "GET /repos/{owner}/{repo}/issues": { id: "issues/list-for-repo" },
    });
    expect(got["GET /repos/{owner}/{repo}/pulls/{n}/comments"]).toBe("pulls.listReviewComments");
    expect(got["DELETE /orgs/{org}/actions/secrets/{name}"]).toBe("actions.deleteOrgSecret");
  });

  it("reads a dotted route as the method name, casing and version included", () => {
    const got = names({ "POST /admin.users.setRegular": { id: "admin_users_setRegular" }, "GET /oauth.v2.access": {}, "GET /oauth.access": {} });
    expect(got["POST /admin.users.setRegular"]).toBe("admin.users.setRegular");
    expect(got["GET /oauth.v2.access"]).toBe("oauth.v2.access");
    expect(got["GET /oauth.access"]).toBe("oauth.access");
  });

  it("recovers a compound's humps from the operationId when the route writes one lower-case run", () => {
    const got = names({ "GET /productcatalog/{id}": { id: "getProductCatalog" } });
    expect(got["GET /productcatalog/{id}"]).toBe("productCatalog.get");
  });
});

describe("naming engine: collisions", () => {
  it("gives twins in one namespace a second word, never an underscore, a raw id or a bare HTTP verb", () => {
    const plan = planNames(resend());
    const seen = new Set<string>();
    for (const row of plan.names) {
      expect(seen.has(row.name), `duplicate ${row.name}`).toBe(false);
      seen.add(row.name);
      expect(row.name).not.toMatch(/_/);
      expect(["post", "put", "patch"]).not.toContain(row.method);
    }
    // On main these two were emails.emails_listReceivingAttachments and emails.listAttachments.
    const got = Object.fromEntries(plan.names.map((row) => [row.operationId, row.name]));
    expect(got["emails/list-attachments"]).toBe("emails.listAttachments");
    expect(got["emails/list-receiving-attachments"]).toBe("emails.listReceivingAttachments");
  });

  it("gives a contested name to the operation whose author wrote it, not one that reached it by shortening", () => {
    // OpenAI: createThreadAndRun shortens to createRun under flat nesting, and
    // its route has fewer path parameters. It must not take createRun from createRun.
    const got = names({
      "POST /threads": { id: "createThread" },
      "GET /threads/{thread_id}": { id: "getThread" },
      "POST /threads/runs": { id: "createThreadAndRun" },
      "POST /threads/{thread_id}/runs": { id: "createRun" },
      "GET /threads/{thread_id}/runs": { id: "listRuns" },
    });
    expect(got["POST /threads/{thread_id}/runs"]).toBe("threads.createRun");
    expect(got["POST /threads/runs"]).toBe("threads.createThreadAndRun");
  });

  it("names a PUT beside a PATCH replace", () => {
    const got = names({ "PATCH /widgets/{id}": {}, "PUT /widgets/{id}": {} });
    expect(got["PATCH /widgets/{id}"]).toBe("widgets.update");
    expect(got["PUT /widgets/{id}"]).toBe("widgets.replace");
  });

  it("tells version twins apart by their version", () => {
    const got = names({ "GET /v1/widgets": {}, "GET /v2/widgets": {} });
    expect(Object.values(got).sort()).toEqual(["widgets.list", "widgets.listV2"]);
  });

  it("records the rule and the losing alternative for every adjusted name", () => {
    const plan = planNames(parseOpenApi("naming.json", spec({ "PATCH /widgets/{id}": {}, "PUT /widgets/{id}": {} })));
    const put = plan.names.find((row) => row.httpMethod === "PUT")!;
    expect(put.rules.adjusted).toContain("collision");
    expect(put.alternatives.map((alt) => alt.name)).toContain("widgets.update");
    expect(put.why.join("\n")).toContain("collision");
  });
});

describe("naming engine: overrides", () => {
  it("x-lockstep-name sets the method, or the resource and the method", () => {
    const got = names({ "POST /emails": { name: "dispatch" }, "POST /emails/batch": { name: "batch.send" } });
    expect(got["POST /emails"]).toBe("emails.dispatch");
    expect(got["POST /emails/batch"]).toBe("batch.send");
  });

  it("names.operations in lockstep.yaml wins over x-lockstep-name", () => {
    const got = names({ "POST /emails": { id: "sendEmail", name: "dispatch" } }, { operations: { sendEmail: "mail.deliver" } });
    expect(got["POST /emails"]).toBe("mail.deliver");
  });

  const widgets = { "GET /widgets": { id: "listWidgets" }, "GET /widgets/{id}": { id: "getWidget" }, "DELETE /widgets/{id}": { id: "deleteWidget" } };

  it("refuses a names.operations key that matches no operation, and reads a lower-case method", () => {
    expect(() => names(widgets, { operations: { listWidgetz: "widgets.all" } })).toThrow(/names\.operations "listWidgetz" matches no operation/);
    expect(() => names(widgets, { operations: { "GET /widget/{id}": "widgets.one" } })).toThrow(/"GET \/widget\/\{id\}" matches no operation/);
    expect(names(widgets, { operations: { "get /widgets/{id}": "widgets.one" } })["GET /widgets/{id}"]).toBe("widgets.one");
    // Two keys for one operation: one of them would be ignored.
    expect(() => names(widgets, { operations: { getWidget: "widgets.one", "GET /widgets/{id}": "widgets.fetch" } })).toThrow(/both name GET \/widgets\/\{id\}/);
  });

  it("refuses two explicit names that ask for one member instead of renaming one of them", () => {
    expect(() => names(widgets, { operations: { listWidgets: "widgets.fetch", getWidget: "widgets.fetch" } })).toThrow(
      /widgets\.fetch is wanted twice: names\.operations "listWidgets" for GET \/widgets, and names\.operations "getWidget" for GET \/widgets\/\{id\}/,
    );
    const marked = { ...widgets, "GET /widgets": { id: "listWidgets", name: "fetch" } };
    expect(() => names(marked, { operations: { getWidget: "widgets.fetch" } })).toThrow(/x-lockstep-name for GET \/widgets, and names\.operations "getWidget"/);
  });

  it("refuses an explicit name that takes a member lockstep.lock pins for another operation", () => {
    const api = parseOpenApi("naming.json", spec(widgets));
    const lock = parseLock(JSON.parse(generateSurfaces(api).files["lockstep.lock"]!));
    // The new route has fewer path parameters than the frozen one, so it would win on the old ordering.
    const grown = parseOpenApi("naming.json", spec({ ...widgets, "DELETE /widgets": { id: "purgeWidgets" } }));
    expect(() => generateSurfaces(grown, { lockfile: lock, naming: { names: { operations: { purgeWidgets: "widgets.delete" } } } })).toThrow(
      /widgets\.delete is wanted twice: lockstep\.lock for DELETE \/widgets\/\{id\}, and names\.operations "purgeWidgets" for DELETE \/widgets\b/,
    );
  });

  it("refuses an x-lockstep-name or names.operations value the TypeScript surface would have to rewrite", () => {
    expect(() => names({ "GET /widgets": { name: "widgets.constructor" } })).toThrow(/x-lockstep-name on GET \/widgets/);
    expect(() => names({ "GET /widgets": { name: "__proto__" } })).toThrow(/x-lockstep-name on GET \/widgets/);
    expect(() => names({ "GET /widgets": { name: "widgetsList(process.exit(7))" } })).toThrow(/x-lockstep-name on GET \/widgets/);
    expect(() => parseNamesConfig({ operations: { listWidgets: "widgets.constructor" } })).toThrow(/operations\.listWidgets/);
    expect(() => parseNamesConfig({ operations: { listWidgets: { method: "constructor" } } })).toThrow(/operations\.listWidgets\.method/);
  });

  it("refuses a names section it cannot honor instead of ignoring it", () => {
    expect(() => parseNamesConfig({ nestin: "nested" })).toThrow(/unknown key "nestin"/);
    expect(() => parseNamesConfig({ nesting: "deep" })).toThrow(/flat or nested/);
    expect(() => parseNamesConfig({ operations: { sendEmail: "emails send" } })).toThrow(/operations\.sendEmail/);
    expect(() => parseNamesConfig({ verbs: { remove: "del" } })).toThrow(/verbs\.remove/);
    expect(parseNamesConfig({ nesting: "nested", maxDepth: 3, verbs: { delete: "remove" } })).toEqual({ nesting: "nested", maxDepth: 3, verbs: { delete: "remove" } });
  });
});

describe("naming engine: casing and reserved words per surface", () => {
  it("spells one decision for each surface", () => {
    const plan = planNames(parseOpenApi("naming.json", spec({ "POST /api-keys/{id}/rotate": {}, "GET /api-keys": {} })));
    const rotate = plan.names.find((row) => row.method === "rotate")!;
    expect(rotate.surfaces).toEqual({ ts: "apiKeys.rotate", python: "api_keys.rotate", go: "APIKeys.Rotate", cli: "api-keys rotate", mcp: "api_keys_rotate" });
  });

  it("emits delete and import as TypeScript members and escapes only what Python refuses", async () => {
    const api = parseOpenApi("naming.json", spec({ "DELETE /widgets/{id}": {}, "GET /widgets": {}, "POST /widgets/import": { id: "widgets/import" } }));
    const files = generateSurfaces(api).files;
    // Design 6.8 class (b): the names from the manifest, the members from the compiler and the Python package.
    const ts = manifestOperations(files).map((row) => row.ts?.path.join("."));
    const py = manifestOperations(files).map((row) => row.python?.path.join("."));
    expect(ts).toEqual(expect.arrayContaining(["widgets.delete", "widgets.import"]));
    expect(ts).not.toContain("widgets.delete_");
    expect(py).toEqual(expect.arrayContaining(["widgets.delete", "widgets.import_"]));
    const dir = writeKit(files, "reserved-members");
    expect(tsProbe(dir, `import { NamingClient } from "./sdk/index.ts";
const client = new NamingClient({ apiKey: "k" });
export const members = [client.widgets.delete, client.widgets.import];
`)).toEqual([]);
    const members = await pyProbe(dir, `import json
from naming import NamingClient
widgets = NamingClient(api_key="k").widgets
print(json.dumps([callable(getattr(widgets, name, None)) for name in ["delete", "import_"]]))
`);
    expect(members).toEqual([true, true]);
  });
});

describe("naming engine: generated surfaces", () => {
  it("nested: TypeScript and Python reach a sub-resource through its parents", async () => {
    const files = generateSurfaces(resend(), { naming: { names: { nesting: "nested" } } }).files;
    // Design 6.8 class (b): the chains from the manifest, reached on the client through the compiler and Python.
    const operations = manifestOperations(files);
    const chains = operations.map((row) => row.ts?.path ?? []);
    const nested = chains.find((path) => path.slice(0, 3).join(".") === "inboxes.threads.emails")!;
    expect(nested).toBeDefined();
    const grant = chains.find((path) => path[0] === "oauth")!;
    expect(grant.length).toBeGreaterThan(2);
    const py = operations.find((row) => row.ts?.path === nested)!.python!.path;
    const dir = writeKit(files, "nested");
    const client = JSON.parse(files["surface-manifest.v2.json"]!).packages as { ts: { clientExport: string }; python: { module: string; clientClass: string } };
    // /oauth holds no operation of its own; it still has a class to hang grants on.
    expect(tsProbe(dir, `import { ${client.ts.clientExport} } from "./sdk/index.ts";
const client = new ${client.ts.clientExport}({ apiKey: "k" });
export const nested = client.${nested.join(".")};
export const grant = client.${grant.join(".")};
`)).toEqual([]);
    const reached = await pyProbe(dir, `import json
from ${client.python.module} import ${client.python.clientClass}
client = ${client.python.clientClass}(api_key="k")
print(json.dumps([type(client.inboxes.threads).__name__, callable(client.${py.join(".")})]))
`);
    expect(reached).toEqual(["InboxesThreadsResource", true]);
    const manifest = JSON.parse(files["surface-manifest.json"]!) as { namespaces?: Array<{ path: string[] }> };
    expect(manifest.namespaces?.some((row) => row.path.join(".") === "inboxes.threads.emails")).toBe(true);
  });

  it("is deterministic: the same spec plans and generates the same bytes twice", () => {
    expect(JSON.stringify(planNames(resend()).names)).toBe(JSON.stringify(planNames(resend()).names));
    const first = generateSurfaces(resend()).files;
    const second = generateSurfaces(resend()).files;
    expect(tsSdkSource(second)).toBe(tsSdkSource(first));
    expect(second["surface-manifest.json"]).toBe(first["surface-manifest.json"]);
  });
});

/**
 * A pin an older ladder chose: the TypeScript and Python spellings of one operation unit, on its own chain. A lock
 * of that time pinned those two targets only (lock format 1), so the other targets are left to the planner.
 */
function pinOldLadder(unit: LockUnitV2, names: { ts: string; python: string }): void {
  const pinned: LockUnitV2["symbols"] = {};
  for (const target of ["ts", "python"] as const) {
    const symbol = unit.symbols[target];
    if (symbol) pinned[target] = { name: names[target], path: [...symbol.path.slice(0, -1), names[target]] };
  }
  unit.symbols = pinned;
  delete unit.pager;
}

/** The mashed resource an older ladder gave POST /widgets/{id}/items: widgetsItems.create, pinned on TypeScript and Python. */
function mashResource(unit: LockUnitV2): void {
  unit.canonical = { resourcePath: ["widgetsItems"], verb: ["create"] };
  unit.symbols = {
    ts: { name: "create", path: ["widgetsItems", "create"] },
    python: { name: "create", path: ["widgetsItems", "create"] },
  };
  delete unit.pager;
}

/** The pinned old-ladder names, read from the kit's manifest (design 6.8 class b): delete_ and the mashed resource. */
function expectOldLadder(files: Record<string, string>): void {
  const ts = manifestOperations(files).map((row) => row.ts?.path.join("."));
  expect(ts).toContain("widgets.delete_");
  expect(ts).toContain("widgetsItems.create");
  expect(ts.some((path) => path?.endsWith("createItem"))).toBe(false);
}

describe("naming engine: lockfile stability", () => {
  const before = { "GET /widgets": { id: "listWidgets" }, "DELETE /widgets/{id}": { id: "deleteWidget" }, "POST /widgets/{id}/items": { id: "createWidgetItem" } };

  it("keeps a name an older kit shipped, even one the engine would no longer choose", () => {
    const api = parseOpenApi("naming.json", spec(before));
    const fresh = parseLock(JSON.parse(generateSurfaces(api).files["lockstep.lock"]!));
    // What a kit generated before this engine pinned: delete_ on TypeScript and a mashed resource.
    const old = structuredClone(fresh);
    for (const unit of Object.values(old.units)) {
      if (unit.kind !== "operation") continue;
      if (unit.route?.startsWith("DELETE ")) pinOldLadder(unit, { ts: "delete_", python: "delete" });
      if (unit.route?.startsWith("POST ")) mashResource(unit);
    }
    const files = generateSurfaces(api, { lockfile: old }).files;
    expectOldLadder(files);
    // The lock that comes back still carries the pins, so the next run keeps them too.
    const again = generateSurfaces(api, { lockfile: parseLock(JSON.parse(files["lockstep.lock"]!)) }).files;
    expect(tsSdkSource(again)).toBe(tsSdkSource(files));
    const report = buildNamesReport(api, { lockfile: old });
    expect(report.rows.find((row) => row.httpMethod === "POST")?.rule.method).toBe("lockfile");
    expect(report.rows.find((row) => row.httpMethod === "POST")?.alternatives.map((alt) => alt.name)).toContain("widgets.createItem");
  });

  it("keeps a frozen name when an edit elsewhere in the operation changes its source hash", () => {
    const api = parseOpenApi("naming.json", spec(before));
    const old = parseLock(JSON.parse(generateSurfaces(api).files["lockstep.lock"]!));
    const deleteKey = "op:id:deleteWidget";
    const postKey = "op:id:createWidgetItem";
    // The same old-ladder pins as above: delete_ on TypeScript and a mashed resource.
    pinOldLadder(old.units[deleteKey]!, { ts: "delete_", python: "delete" });
    mashResource(old.units[postKey]!);
    // Resend's repro: one path parameter description changes, nothing about the name does.
    const doc = JSON.parse(spec(before)) as { paths: Record<string, Record<string, { parameters?: Array<{ description?: string }>; description?: string }>> };
    doc.paths["/widgets/{id}"]!.delete!.parameters![0]!.description = "The widget identifier.";
    doc.paths["/widgets/{id}/items"]!.post!.description = "Adds one item to a widget.";
    const edited = parseOpenApi("naming.json", JSON.stringify(doc));
    const editedLock = parseLock(JSON.parse(generateSurfaces(edited).files["lockstep.lock"]!));
    expect(editedLock.units[deleteKey]!.contract).not.toBe(old.units[deleteKey]!.contract);
    expect(editedLock.units[postKey]!.contract).not.toBe(old.units[postKey]!.contract);

    const files = generateSurfaces(edited, { lockfile: old }).files;
    expectOldLadder(files);
    // The lock that comes back carries the new contract and the old names, so the next run keeps them too.
    const next = parseLock(JSON.parse(files["lockstep.lock"]!));
    expect(next.units[deleteKey]).toMatchObject({ contract: editedLock.units[deleteKey]!.contract, canonical: { verb: ["delete"] }, symbols: { ts: { name: "delete_" } } });
    expect(next.units[postKey]).toMatchObject({ contract: editedLock.units[postKey]!.contract, canonical: { resourcePath: ["widgetsItems"], verb: ["create"] } });
    expect(tsSdkSource(generateSurfaces(edited, { lockfile: next }).files)).toBe(tsSdkSource(files));

    // lockstep upgrade still lists the rename, holds it until accepted, and moves it when accepted.
    const config = generationClientConfig();
    const held = applyUpgrade(edited, old, config, []);
    expect(held.accepted).toEqual([]);
    expect(held.pending.find((row) => row.key === postKey)).toMatchObject({ before: { resource: "widgetsItems", method: "create" }, after: { resource: "widgets", method: "createItem" } });
    expect(held.lock.units[postKey]).toMatchObject({ canonical: { resourcePath: ["widgetsItems"], verb: ["create"] }, symbols: { ts: { name: "create" } }, contract: editedLock.units[postKey]!.contract });
    expect(held.lock.units[deleteKey]?.symbols.ts?.name).toBe("delete_");
    const taken = applyUpgrade(edited, old, config, ["POST /widgets/{id}/items"]);
    expect(taken.lock.units[postKey]).toMatchObject({ canonical: { resourcePath: ["widgets"], verb: ["create", "item"] } });
    expect(manifestOperations(generateSurfaces(edited, { lockfile: taken.lock }).files).map((row) => row.ts?.path.join("."))).toContain("widgets.createItem");
  });

  it("plans a new operation around the frozen names instead of renaming them", () => {
    const api = parseOpenApi("naming.json", spec(before));
    const lock = parseLock(JSON.parse(generateSurfaces(api).files["lockstep.lock"]!));
    const grown = parseOpenApi("naming.json", spec({ ...before, "PUT /widgets/{id}": { id: "replaceWidget" }, "POST /widgets/{id}/archive": {} }));
    const wide = generateSurfaces(grown, { lockfile: lock }).files;
    const names = (JSON.parse(wide["surface-manifest.json"]!) as { operations: Array<{ operationId: string; semantic: { ts: { resource: string; method: string } } }> }).operations;
    const of = (id: string) => names.find((row) => row.operationId === id)!.semantic.ts;
    expect(of("listWidgets")).toMatchObject({ resource: "widgets", method: "list" });
    expect(of("deleteWidget")).toMatchObject({ resource: "widgets", method: "delete" });
    expect(of("createWidgetItem")).toMatchObject({ resource: "widgets", method: "createItem" });
    expect(of("replaceWidget")).toMatchObject({ resource: "widgets", method: "replace" });
  });

  it("a nested kit regenerates byte for byte from its own lockfile", () => {
    const options = { naming: { names: { nesting: "nested" as const } } };
    const first = generateSurfaces(resend(), options).files;
    const lock = parseLock(JSON.parse(first["lockstep.lock"]!));
    expect(Object.values(lock.units).some((unit) => unit.canonical?.resourcePath.join(".") === "inboxes.threads.emails")).toBe(true);
    const second = generateSurfaces(resend(), { ...options, lockfile: lock }).files;
    expect(tsSdkSource(second)).toBe(tsSdkSource(first));
    expect(pySdkSource(second)).toBe(pySdkSource(first));
    expect(second["lockstep.lock"]).toBe(formatLock(lock));
    // Flipping the policy does not move a shipped name either: the lock wins until lockstep upgrade. With the
    // policy gone the kit is nested by the default (design-pr3 decision 4), which also keeps the flat spelling of
    // each nested name as a deprecated alias: every shipped name stays, and only those aliases are added.
    const flat = generateSurfaces(resend(), { lockfile: lock }).files;
    expect(flat["surface-manifest.json"]).toBe(first["surface-manifest.json"]);
    const added = tsSdkSource(flat)!.split("\n").filter((line) => !tsSdkSource(first)!.includes(line));
    expect(added.length).toBeGreaterThan(0);
    // A native alias is a deprecated method that warns once and calls the renamed one (design-pr6 5.11), plus the
    // imports of the types its signature names; the descriptor of the renamed method records the old name.
    const alias = /"renamedFrom":\[|@deprecated Renamed to `|this\.#warn\(|return this\.#client\.|^\s*\}$|^ {2}[A-Za-z_$][\w$]*\(.*\): (APIPromise|PagePromise|Promise)<.*> \{$|^import /;
    expect(added.filter((line) => line.trim() && !alias.test(line))).toEqual([]);
  });
});

describe("lockstep names report", () => {
  const harborPath = resolve("examples/harbor/openapi.yaml");
  const harbor = () => parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));

  it("lists every Harbor operation with its rule, its alternatives and no fallback name", () => {
    const report = buildNamesReport(harbor());
    expect(report.rows).toHaveLength(12);
    expect(report.summary.fallbacks).toEqual([]);
    const add = report.rows.find((row) => row.operationId === "addOrderItem")!;
    expect(add.emitted).toMatchObject({ ts: "orders.addItem", python: "orders.add_item", cli: "orders add-item", go: "Orders.AddItem" });
    expect(add.rule.method).toBe("id.verb");
    expect(add.alternatives.map((alt) => alt.name)).toEqual(expect.arrayContaining(["orders.create", "orders.items.add"]));
    const text = formatNamesReport(report, { why: true });
    expect(text).toContain("fallback names: 0");
    expect(text).toContain('operationId "addOrderItem" leads with the verb "add"');
    expect(JSON.parse(formatNamesReport(report, { format: "json" })).rows).toHaveLength(12);
  });

  it("counts a name the collision ladder reached by its last resort as a fallback", () => {
    // A trailing slash names nothing, so both routes read as GET /widgets and only the last rungs tell them apart.
    const report = buildNamesReport(parseOpenApi("naming.json", spec({ "GET /widgets": {}, "GET /widgets/": {} })));
    const twin = report.rows.find((row) => row.path === "/widgets/")!;
    expect(twin.emitted.ts).toBe("widgets.listViaGet");
    expect(twin.rule.adjusted).toContain("collision.fallback");
    expect(report.summary.fallbacks).toEqual(["ts widgets.listViaGet"]);
    // A second word from the route is not a fallback: PUT beside PATCH is replace, v2 beside v1 is listV2.
    expect(buildNamesReport(parseOpenApi("naming.json", spec({ "PATCH /widgets/{id}": {}, "PUT /widgets/{id}": {} }))).summary.fallbacks).toEqual([]);
    expect(buildNamesReport(parseOpenApi("naming.json", spec({ "GET /v1/widgets": {}, "GET /v2/widgets": {} }))).summary.fallbacks).toEqual([]);
  });

  it("names --json keeps the summary, and --strict refuses a fallback with --json too", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-names-json-"));
    try {
      const file = join(dir, "naming.json");
      writeFileSync(file, spec({ "GET /widgets": {}, "GET /widgets/": {} }));
      const run = (...args: string[]) => spawnSync(process.execPath, [resolve("dist/src/cli.js"), "names", file, ...args], { cwd: dir, encoding: "utf8" });
      const strict = run("--json", "--strict");
      expect(strict.status).toBe(1);
      const out = JSON.parse(strict.stdout) as { style: { nesting: string }; summary: { fallbacks: string[]; byRule: Record<string, number> }; operations: Array<{ key: string; names: Record<string, unknown>; rule?: unknown }> };
      expect(out.summary.fallbacks.length).toBeGreaterThan(0);
      expect(Object.keys(out.summary.byRule).length).toBeGreaterThan(0);
      expect(out.operations).toHaveLength(2);
      expect(out.operations[0]!.rule).toBeUndefined();
      const why = JSON.parse(run("--json", "--why").stdout) as { operations: Array<{ rule?: { method: string }; why?: string[] }> };
      expect(why.operations.every((row) => row.rule !== undefined && Array.isArray(row.why))).toBe(true);
      expect(run("--json").status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports the names the kit emits, read back from the surface plan", () => {
    const api = harbor();
    const report = buildNamesReport(api);
    const manifest = JSON.parse(generateSurfaces(api).files["surface-manifest.json"]!) as { operations: Array<{ semantic: { ts: { resource: string; method: string } } }> };
    expect(report.rows.map((row) => row.emitted.ts)).toEqual(manifest.operations.map((row) => `${row.semantic.ts.resource}.${row.semantic.ts.method}`));
  });
});
