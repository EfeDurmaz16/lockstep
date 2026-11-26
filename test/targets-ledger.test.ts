import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LEDGER_FILE, addresses, closeLedger, openLedger, removalRequest, teardown } from "../src/targets/ledger.js";
import type { LedgerEntry } from "../src/targets/types.js";
import type { Exchange } from "../src/wirekit/exchange.js";
import { tempDir } from "./fixtures/targets/harness.js";

const dirs: Array<{ remove(): void }> = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) dir.remove();
});
const runDir = (): string => {
  const made = tempDir("ledger");
  dirs.push(made);
  return made.dir;
};

const widget = (subject: string, id: string, seq = 0): LedgerEntry => ({
  subject,
  flow: "flow-1",
  created: "POST /widgets",
  resource: "widgets",
  id,
  remove: { operationKey: "DELETE /widgets/{id}", path: { id } },
  createdSeq: seq,
});

const answered = (status: number, seq = 7): Exchange => ({
  seq,
  attempt: 0,
  stepIndex: -2,
  request: { method: "DELETE", path: "/x", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" },
  response: { status, headers: [], bodyBase64: "", bodyBytes: 0 },
  clientAborted: false,
  startedMs: 0,
  durationMs: 0,
});

describe("removalRequest and addresses", () => {
  it("fills the template and percent-encodes the values", () => {
    expect(removalRequest("DELETE /widgets/{id}", { id: "w 1/2" })).toEqual({ method: "DELETE", path: "/widgets/w%201%2F2" });
    expect(removalRequest("DELETE /orgs/{org}/widgets/{id}#removeWidget", { org: "o1", id: "w1" })).toEqual({ method: "DELETE", path: "/orgs/o1/widgets/w1" });
  });

  it("gives nothing when a value is missing or the key is not an operation key", () => {
    expect(removalRequest("DELETE /widgets/{id}", {})).toBeUndefined();
    expect(removalRequest("DELETE /widgets/{id}", { id: "" })).toBeUndefined();
    expect(removalRequest("widgets", { id: "w1" })).toBeUndefined();
  });

  it("matches only the exact removal: same method, same segments after decoding", () => {
    const entry = widget("ts", "w 1");
    expect(addresses(entry, "DELETE", "/widgets/w%201")).toBe(true);
    expect(addresses(entry, "delete", "/widgets/w%201/")).toBe(true);
    expect(addresses(entry, "DELETE", "/widgets/w%201/parts")).toBe(false);
    expect(addresses(entry, "DELETE", "/widgets")).toBe(false);
    expect(addresses(entry, "DELETE", "/widgets/w2")).toBe(false);
    expect(addresses(entry, "PATCH", "/widgets/w%201")).toBe(false);
    expect(addresses({ ...entry, remove: undefined }, "DELETE", "/widgets/w%201")).toBe(false);
  });
});

describe("openLedger", () => {
  it("owns what it recorded, and nothing else", () => {
    const ledger = openLedger(runDir());
    expect(ledger.owns("DELETE", "/widgets/w_1")).toBe(false);
    ledger.record(widget("ts", "w_1"));
    expect(ledger.owns("DELETE", "/widgets/w_1")).toBe(true);
    expect(ledger.owns("DELETE", "/widgets/w_2")).toBe(false);
    expect(ledger.owns("DELETE", "/widgets")).toBe(false);
    closeLedger(ledger);
  });

  it("has the line on disk when record returns", () => {
    const dir = runDir();
    const ledger = openLedger(dir);
    ledger.record(widget("ts", "w_1", 3));
    const lines = readFileSync(join(dir, LEDGER_FILE), "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([{ t: "created", entry: widget("ts", "w_1", 3) }]);
    closeLedger(ledger);
  });

  it("keys by subject, resource and id: six subjects with one fixed id are six entries", () => {
    const dir = runDir();
    const ledger = openLedger(dir);
    const subjects = ["ts", "python", "python-async", "go", "cli", "mcp"];
    for (const subject of subjects) ledger.record(widget(subject, "cus_101"));
    ledger.record(widget("ts", "cus_101"));
    expect(ledger.pending().map((entry) => entry.subject)).toEqual(subjects);
    ledger.markRemoved(widget("go", "cus_101"), 204, 9);
    expect(ledger.pending().map((entry) => entry.subject)).toEqual(["ts", "python", "python-async", "cli", "mcp"]);
    expect(ledger.owns("DELETE", "/widgets/cus_101")).toBe(true);
    for (const subject of subjects) ledger.markRemoved(widget(subject, "cus_101"), 404, 10);
    expect(ledger.pending()).toEqual([]);
    expect(ledger.owns("DELETE", "/widgets/cus_101")).toBe(false);
    // 6 created, 6 removed: the second record of ts and the second markRemoved of go wrote nothing.
    expect(readFileSync(join(dir, LEDGER_FILE), "utf8").trim().split("\n")).toHaveLength(12);
    closeLedger(ledger);
  });

  it("is read back by a second open: pending, removed and ownership survive", () => {
    const dir = runDir();
    const first = openLedger(dir);
    first.record(widget("ts", "w_1"));
    first.record(widget("go", "w_2"));
    first.record({ ...widget("cli", "w_3"), remove: undefined });
    first.markRemoved(widget("ts", "w_1"), 204, 4);
    closeLedger(first);

    const second = openLedger(dir);
    expect(second.pending().map((entry) => entry.id)).toEqual(["w_2", "w_3"]);
    expect(second.owns("DELETE", "/widgets/w_1")).toBe(false);
    expect(second.owns("DELETE", "/widgets/w_2")).toBe(true);
    expect(second.owns("DELETE", "/widgets/w_3")).toBe(false);
    second.record(widget("ts", "w_1"));
    expect(second.owns("DELETE", "/widgets/w_1")).toBe(true);
    closeLedger(second);
  });

  it("takes a last line a killed process cut short off the file, so the next record starts on its own line", () => {
    const dir = runDir();
    const first = openLedger(dir);
    first.record(widget("ts", "w_1"));
    closeLedger(first);
    appendFileSync(join(dir, LEDGER_FILE), '{"t":"created","entry":{"subj');
    const second = openLedger(dir);
    expect(second.pending().map((entry) => entry.id)).toEqual(["w_1"]);
    second.record(widget("ts", "w_2"));
    closeLedger(second);
    const third = openLedger(dir);
    expect(third.pending().map((entry) => entry.id)).toEqual(["w_1", "w_2"]);
    closeLedger(third);
    expect(readFileSync(join(dir, LEDGER_FILE), "utf8")).not.toContain('"subj{');
  });

  it("finishes a last line that is whole but lost its newline", () => {
    const dir = runDir();
    appendFileSync(join(dir, LEDGER_FILE), JSON.stringify({ t: "created", entry: widget("ts", "w_1") }));
    const ledger = openLedger(dir);
    ledger.record(widget("ts", "w_2"));
    closeLedger(ledger);
    const again = openLedger(dir);
    expect(again.pending().map((entry) => entry.id)).toEqual(["w_1", "w_2"]);
    closeLedger(again);
  });

  it("refuses to open a ledger with a whole line it cannot read", () => {
    const broken = runDir();
    appendFileSync(join(broken, LEDGER_FILE), 'not json\n{"t":"created","entry":{}}\n');
    expect(() => openLedger(broken)).toThrow(/ledger\.ndjson:1: not JSON/);
    const wrong = runDir();
    appendFileSync(join(wrong, LEDGER_FILE), '{"t":"created","entry":{"id":1}}\n{"t":"x"}\n');
    expect(() => openLedger(wrong)).toThrow(/ledger\.ndjson:1: not a ledger line/);
  });

  it("hands out copies: changing what pending returned does not change the ledger", () => {
    const ledger = openLedger(runDir());
    ledger.record(widget("ts", "w_1"));
    ledger.pending()[0]!.id = "other";
    expect(ledger.pending()[0]!.id).toBe("w_1");
    closeLedger(ledger);
  });
});

describe("teardown", () => {
  it("removes newest first and marks each entry with the status it got", async () => {
    const ledger = openLedger(runDir());
    ledger.record(widget("ts", "w_1"));
    ledger.record(widget("ts", "w_2"));
    ledger.record(widget("go", "w_3"));
    const order: string[] = [];
    const report = await teardown(ledger, async (operationKey, path) => {
      order.push(`${operationKey} ${path.id}`);
      return answered(path.id === "w_2" ? 404 : 204);
    });
    expect(order).toEqual(["DELETE /widgets/{id} w_3", "DELETE /widgets/{id} w_2", "DELETE /widgets/{id} w_1"]);
    expect(report).toEqual({ removed: 3, failed: [], skipped: 0 });
    expect(ledger.pending()).toEqual([]);
    closeLedger(ledger);
  });

  it("sends one removal for entries that share a resource, and marks them all", async () => {
    const ledger = openLedger(runDir());
    for (const subject of ["ts", "python", "go"]) ledger.record(widget(subject, "cus_101"));
    let calls = 0;
    const report = await teardown(ledger, async () => {
      calls += 1;
      return answered(204);
    });
    expect(calls).toBe(1);
    expect(report.removed).toBe(3);
    expect(ledger.pending()).toEqual([]);
    closeLedger(ledger);
  });

  it("keeps what could not be removed pending and says why: refused, no answer, not sent, a throw", async () => {
    const ledger = openLedger(runDir());
    ledger.record(widget("ts", "refused"));
    ledger.record(widget("ts", "silent"));
    ledger.record(widget("ts", "unsent"));
    ledger.record(widget("ts", "throws"));
    ledger.record({ ...widget("ts", "no-delete"), remove: undefined });
    const report = await teardown(ledger, async (_key, path) => {
      if (path.id === "refused") return answered(599);
      if (path.id === "silent") return { ...answered(204), response: undefined };
      if (path.id === "throws") throw new Error("socket closed");
      return undefined;
    });
    expect(report.removed).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.failed.map((item) => [item.entry.id, item.status, item.detail])).toEqual([
      ["throws", undefined, "the removal failed: socket closed"],
      ["unsent", undefined, "the removal was not sent"],
      ["silent", undefined, "the removal got no response"],
      ["refused", 599, "the removal was answered 599"],
    ]);
    expect(ledger.pending().map((entry) => entry.id)).toEqual(["refused", "silent", "unsent", "throws", "no-delete"]);
    closeLedger(ledger);
  });
});
