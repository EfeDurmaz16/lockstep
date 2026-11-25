// Exemplar settlements bind to the note they were written against: a ruling settles a verdict only
// while the verdict still says the same (numbers aside), an open ruling never settles, and a ruling
// written against another note is stale. Each case is one way a stale reason used to pass for settled.
import { describe, expect, it } from "vitest";
import { exemplarSettlementFor, type SettlementsFile } from "../calibrate/settle.js";

const file: SettlementsFile = {
  schema: "bench.settlements/v1",
  calibration: [],
  exemplars: [
    { row: "ts-sdk/E1", exemplar: "stripe-node", status: "fail", ruling: "instrument-gap", why: "every status surfaced as one class", note: "every scripted status surfaced as StripeAuthenticationError" },
    { row: "py-sdk/C6", exemplar: "openai-python", status: "partial", ruling: "exemplar-fails", why: "one module is too long", note: "import takes 0.16 s at 5 operations, but responses.py has 6190 lines" },
    { row: "docs/A2", exemplar: "openai-node", status: "fail", ruling: "open", why: "not reviewed", note: "no verifier" },
    { row: "go-sdk/D3", exemplar: "go-github", status: "partial", ruling: "instrument-gap", why: "written before notes were stored" },
    { row: "ts-sdk/Te1", exemplar: "openai-node", status: "unknown", ruling: "instrument-gap", why: "the suite is not run", note: "3786 test cases for 9 operations; bench does not run the kit's own suite yet" },
  ],
};

describe("exemplar settlements", () => {
  it("is stale when the verdict's note changed since the ruling", () => {
    expect(exemplarSettlementFor(file, "ts-sdk/E1", "stripe-node", "fail", "status classes: 409: only the unknown-status class StripeAPIError")?.state).toBe("stale");
  });
  it("still settles when only a number in the note moved", () => {
    expect(exemplarSettlementFor(file, "py-sdk/C6", "openai-python", "partial", "import takes 0.17 s at 5 operations, but responses.py has 6190 lines")?.state).toBe("settled");
  });
  it("is stale when a count fell to 0: a reader that broke and found nothing is a new finding", () => {
    expect(exemplarSettlementFor(file, "ts-sdk/Te1", "openai-node", "unknown", "3790 test cases for 9 operations; bench does not run the kit's own suite yet")?.state).toBe("settled");
    expect(exemplarSettlementFor(file, "ts-sdk/Te1", "openai-node", "unknown", "0 test cases for 0 operations; bench does not run the kit's own suite yet")?.state).toBe("stale");
  });
  it("never settles an open ruling", () => {
    expect(exemplarSettlementFor(file, "docs/A2", "openai-node", "fail", "no verifier")?.state).toBe("open");
  });
  it("is stale when the ruling stores no note", () => {
    expect(exemplarSettlementFor(file, "go-sdk/D3", "go-github", "partial", "38 services have no Example")?.state).toBe("stale");
  });
});
