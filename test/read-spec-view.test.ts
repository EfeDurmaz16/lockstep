import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { matchTemplate } from "../src/match/template.js";
import { loadSpecView } from "../src/read/spec-view.js";

const DIR = resolve("test/fixtures/read/core/spec");
const ACCOUNTING = resolve(DIR, "accounting.yaml");
const PAYROLL = resolve(DIR, "payroll.yaml");

describe("loadSpecView", () => {
  it("reads one API from two files, in file order (methods in the compiler's order), with each file's base path", () => {
    const view = loadSpecView([ACCOUNTING, PAYROLL]);
    expect(view.title).toBe("Ledger Accounting");
    expect(view.files).toEqual([ACCOUNTING, PAYROLL]);
    expect(view.baseUrl).toBe("https://api.ledger.test/api.xro/2.0");
    expect(view.basePaths).toEqual(["/api.xro/2.0", "/payroll.xro/1.0"]);
    expect(view.operations.map((op) => `${op.key} ${op.operationId} ${op.file === ACCOUNTING ? "a" : "p"}`)).toEqual([
      "GET /Invoices/{InvoiceID} getInvoice a",
      "GET /Invoices/{InvoiceID}/pdf getInvoiceAsPdf a",
      "GET /Invoices listInvoices a",
      "POST /Invoices createInvoice a",
      "GET /Employees listEmployees p",
    ]);
  });

  it("keeps the first operation of a colliding key and says so in omitted", () => {
    const view = loadSpecView([ACCOUNTING, PAYROLL]);
    expect(view.operations.filter((op) => op.key === "GET /Invoices/{InvoiceID}").map((op) => op.operationId)).toEqual(["getInvoice"]);
    expect(view.omitted).toEqual([{ method: "GET", path: "/Invoices/{InvoiceID}", reason: `${PAYROLL}: GET /Invoices/{InvoiceID} is also declared in ${ACCOUNTING}; the first file's operation is kept` }]);
  });

  it("matches on x-path and keeps the spec path as the key", () => {
    const view = loadSpecView([ACCOUNTING]);
    const pdf = view.operations.find((op) => op.operationId === "getInvoiceAsPdf")!;
    expect(pdf).toMatchObject({ key: "GET /Invoices/{InvoiceID}/pdf", path: "/Invoices/{InvoiceID}/pdf", matchPath: "/Invoices/{InvoiceID}", xPath: "/Invoices/{InvoiceID}", tags: ["Accounting", "Files"] });
    const hits = matchTemplate(view.table, "GET", "/api.xro/2.0/Invoices/{id}", { basePaths: view.basePaths });
    expect(hits.map((hit) => (hit.kind === "exact" ? hit.value.operationId : hit.kind))).toEqual(["getInvoice", "getInvoiceAsPdf"]);
    const concrete = view.match("GET", "/api.xro/2.0/Invoices/42");
    expect(concrete.kind === "match" ? concrete.value.operationId : concrete.kind).toBe("getInvoice");
  });

  it("carries deprecated, parameters and the top-level body fields", () => {
    const view = loadSpecView([ACCOUNTING]);
    const list = view.operations.find((op) => op.operationId === "listInvoices")!;
    expect(list).toMatchObject({ deprecated: true, queryParams: ["page"], hasBody: false, bodyFields: [], kind: "list" });
    const create = view.operations.find((op) => op.operationId === "createInvoice")!;
    expect(create).toMatchObject({ deprecated: false, hasBody: true, bodyFields: ["Reference", "Total"], tags: [] });
    expect(view.operations.find((op) => op.operationId === "getInvoice")).toMatchObject({ pathParams: ["InvoiceID"], deprecated: false });
  });
});
