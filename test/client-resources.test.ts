import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { nameInputs, planNames, type CanonicalPlan, type PlanOptions } from "../src/client/names/solve.js";
import { resourceTree } from "../src/client/resources.js";
import type { ResourceNode } from "../src/client/model.js";
import { PROFILES } from "../src/client/targets/registry.js";
import { graphFromV1 } from "./support/graph-literal.js";

const ROOT = join(import.meta.dirname, "..");

function treeOf(fixture: string, options: PlanOptions = {}): { tree: ResourceNode; plan: CanonicalPlan } {
  const file = join(ROOT, "test/fixtures/traps-pr3", fixture);
  const graph = graphFromV1(file, readFileSync(file, "utf8"));
  const plan = planNames(nameInputs(graph), options);
  return { tree: resourceTree(plan, PROFILES), plan };
}

function child(node: ResourceNode, segment: string): ResourceNode {
  const found = node.children.find((row) => row.segment === segment);
  if (!found) throw new Error(`no child ${segment} under ${node.path.join(".") || "the root"}: ${node.children.map((row) => row.segment).join(", ")}`);
  return found;
}

describe("resourceTree", () => {
  test("a nested tree: one accessor per segment where the target nests, one joined namespace where it does not", () => {
    const { tree } = treeOf("nested-resources.yaml");
    expect(tree.path).toEqual([]);
    expect(tree.children.map((node) => node.segment)).toEqual(["inboxes", "terminal"]);
    const inboxes = child(tree, "inboxes");
    expect(inboxes.operations).toEqual(["GET /inboxes", "POST /inboxes", "GET /inboxes/{inbox_id}"]);
    const messages = child(child(inboxes, "threads"), "messages");
    expect(messages.path).toEqual(["inboxes", "threads", "messages"]);
    expect(messages.operations).toEqual(["GET /inboxes/{inbox_id}/threads/{thread_id}/messages", "POST /inboxes/{inbox_id}/threads/{thread_id}/messages/{message_id}/reply"]);
    expect(messages.symbols.ts).toMatchObject({ name: "messages", path: ["inboxes", "threads", "messages"], pinned: false });
    expect(messages.symbols.python).toMatchObject({ name: "messages", path: ["inboxes", "threads", "messages"] });
    expect(messages.symbols.go).toMatchObject({ name: "InboxesThreadsMessages", path: ["InboxesThreadsMessages"] });
    expect(messages.symbols.mcp).toMatchObject({ name: "inboxes_threads_messages", path: ["inboxes_threads_messages"] });
    expect(messages.symbols.cli).toMatchObject({ name: "inboxes threads messages", path: ["inboxes", "threads", "messages"] });
    expect(messages.symbols.docs).toMatchObject({ name: "inboxes-threads-messages" });
    expect(messages.classes).toEqual({ ts: "InboxesThreadsMessagesResource", python: "InboxesThreadsMessagesResource", pythonAsync: "AsyncInboxesThreadsMessagesResource", go: "InboxesThreadsMessagesService" });
  });

  test("a chain whose flat spelling was its own resource keeps it as a deprecated accessor on the targets that nest", () => {
    const { tree } = treeOf("nested-resources.yaml");
    const terminal = child(tree, "terminal");
    expect(terminal.operations).toEqual([]);
    const readers = child(terminal, "readers");
    expect(readers.operations).toEqual(["GET /terminal/readers", "GET /terminal/readers/{reader_id}"]);
    expect(readers.symbols.ts?.aliases).toEqual([["terminalReaders"]]);
    expect(readers.symbols.python?.aliases).toEqual([["terminal_readers"]]);
    expect(readers.symbols.go?.aliases).toBeUndefined();
    // inboxes.threads: its flat operations lived on `inboxes`, which still exists, so the node has no alias.
    expect(child(child(tree, "inboxes"), "threads").symbols.ts?.aliases).toBeUndefined();
  });

  test("a flat plan is one level", () => {
    const { tree } = treeOf("nested-resources.yaml", { defaultNesting: "flat" });
    expect(tree.children.map((node) => node.path)).toEqual([["inboxes"], ["terminalReaders"]]);
    expect(tree.children.every((node) => node.children.length === 0)).toBe(true);
    expect(child(tree, "terminalReaders").symbols.cli).toMatchObject({ name: "terminal-readers", path: ["terminal-readers"] });
  });

  test("an RPC-style API takes the flat fallback: the first dotted group is the resource, the rest the method", () => {
    const { tree, plan } = treeOf("rpc-style.yaml");
    expect(plan.style.nesting).toBe("flat");
    expect(tree.children.map((node) => node.segment)).toEqual(["chat", "conversations", "users"]);
    expect(tree.children.every((node) => node.children.length === 0)).toBe(true);
    const users = child(tree, "users");
    expect(new Set(users.operations)).toEqual(new Set(["GET /users.info", "GET /users.profile.get", "POST /users.profile.set"]));
    const names = [...plan.names.values()].map((name) => name.full);
    expect(names).toEqual(expect.arrayContaining(["users.profileGet", "users.profileSet", "users.info", "chat.postMessage"]));
  });

  test("names.nesting outranks the RPC fallback", () => {
    const { tree } = treeOf("rpc-style.yaml", { config: { nesting: "nested" } });
    expect(child(child(tree, "users"), "profile").operations).toEqual(["GET /users.profile.get", "POST /users.profile.set"]);
  });
});
