import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, formatCannotJudge, formatExitTable, judgeAdapt, judgeAudit, judgeOracleCheck, judgeTrust } from "../src/exit-policy.js";
import type { AuditFinding } from "../src/audit.js";
import type { TrustProbe, TrustReport } from "../src/trust.js";
import { formatServeBanner, serveAuthLine } from "../src/serve-banner.js";

const finding = { severity: "high", class: "client" } as AuditFinding;
const run = { scenario: "s", steps: [], report: { ok: true, observations: [], mismatches: [] } } as unknown as AuditResultRun;
type AuditResultRun = Parameters<typeof judgeAudit>[0]["result"]["runs"][number];

function probe(status: number | undefined): TrustProbe {
  return { operationId: `op${status}`, method: "GET", path: "/x", status, ok: status !== undefined && status < 300 };
}

function trust(probed: TrustProbe[], findings: TrustReport["findings"] = []): Pick<TrustReport, "findings" | "coverage" | "probed"> {
  return { findings, probed, coverage: { probeable: probed.length || 1, probed: probed.length, skipped: 0, limit: 8 } };
}

describe("audit judgment", () => {
  it("is 0 only when scenarios ran against a client and nothing disagreed", () => {
    expect(judgeAudit({ result: { findings: [], runs: [run], mode: "live" }, clients: 1, harnessCouldNotDrive: false }).exit).toBe(EXIT.ok);
  });

  it("is 1 on a finding", () => {
    expect(judgeAudit({ result: { findings: [finding], runs: [run], mode: "live" }, clients: 1, harnessCouldNotDrive: false }).exit).toBe(EXIT.finding);
  });

  it("is 2 with no audit mode, and names the setting", () => {
    const judgment = judgeAudit({ result: { findings: [], runs: [], mode: undefined as never }, clients: 0, harnessCouldNotDrive: false });
    expect(judgment.exit).toBe(EXIT.cannotJudge);
    expect(judgment.cannotJudge?.reason).toContain("sets no audit mode");
    expect(judgment.cannotJudge?.reason).not.toContain("undefined");
  });

  it("is 2 when the scenario source is empty", () => {
    const judgment = judgeAudit({ result: { findings: [], runs: [], mode: "live" }, clients: 1, harnessCouldNotDrive: false, scenariosPath: "scenarios/empty.yaml" });
    expect(judgment.cannotJudge?.reason).toBe("scenarios/empty.yaml has 0 scenarios, so nothing ran");
  });

  it("is 2 when no client is configured, even though HTTP ran", () => {
    const judgment = judgeAudit({ result: { findings: [], runs: [run], mode: "live" }, clients: 0, harnessCouldNotDrive: false });
    expect(judgment.exit).toBe(EXIT.cannotJudge);
    expect(judgment.cannotJudge?.next[0]).toContain("lockstep adapt");
  });

  it("is 2, not 1, when every finding is the harness failing to drive the client", () => {
    const judgment = judgeAudit({ result: { findings: [finding], runs: [run], mode: "live" }, clients: 1, harnessCouldNotDrive: true });
    expect(judgment.exit).toBe(EXIT.cannotJudge);
  });
});

describe("trust judgment", () => {
  it("is 0 when at least one GET answered 2xx and nothing disagreed", () => {
    expect(judgeTrust(trust([probe(200), probe(404)])).exit).toBe(EXIT.ok);
  });

  it("is 1 on a blocking finding even when no GET answered 2xx", () => {
    const blocking = { kind: "spec-wire", step: "x", cause: "c", severity: "high" } as TrustReport["findings"][number];
    expect(judgeTrust(trust([probe(404)], [blocking])).exit).toBe(EXIT.finding);
  });

  it("is 2 when every GET is refused, and asks for a token", () => {
    const judgment = judgeTrust(trust([probe(401), probe(401), probe(403)]));
    expect(judgment.exit).toBe(EXIT.cannotJudge);
    expect(judgment.cannotJudge?.reason).toContain("2 x 401, 1 x 403");
    expect(judgment.cannotJudge?.next[0]).toBe("export LOCKSTEP_TOKEN=<a token for this API>");
    expect(judgeTrust(trust([probe(401)]), { tokenSet: true }).cannotJudge?.next[0]).toContain("was refused");
  });

  it("is 2 when no GET got an HTTP response", () => {
    expect(judgeTrust(trust([probe(undefined)]), { baseUrl: "http://127.0.0.1:1" }).cannotJudge?.reason).toBe("no GET to http://127.0.0.1:1 received an HTTP response");
  });

  it("is 2 when the spec has nothing trust can probe", () => {
    const report = { findings: [], probed: [], coverage: { probeable: 0, probed: 0, skipped: 0, limit: 8 } };
    expect(judgeTrust(report).cannotJudge?.next[0]).toContain("lockstep audit");
  });
});

describe("adapt judgment", () => {
  it("suggests the other language only when the language was guessed", () => {
    const guessed = judgeAdapt({ pkg: "resend", language: "py", languageExplicit: false, mapped: 0, total: 142 });
    expect(guessed.exit).toBe(EXIT.cannotJudge);
    expect(guessed.cannotJudge?.reason).toBe("resend (PyPI) mapped 0 of 142 operations, so no mapping was recorded");
    expect(guessed.cannotJudge?.next[0]).toBe("lockstep adapt resend --language ts   (the language was guessed as py)");
    const explicit = judgeAdapt({ pkg: "resend", language: "ts", languageExplicit: true, mapped: 0, total: 142 });
    expect(explicit.cannotJudge?.next.join("\n")).not.toContain("--language");
    expect(judgeAdapt({ pkg: "resend", language: "ts", languageExplicit: true, mapped: 1, total: 142 }).exit).toBe(EXIT.ok);
  });
});

describe("check --against judgment", () => {
  it("keeps omissions and findings at 1 and moves inconclusive to 2", () => {
    expect(judgeOracleCheck({ ok: true, findings: 0, inconclusive: false }, false).exit).toBe(EXIT.ok);
    expect(judgeOracleCheck({ ok: false, findings: 2, inconclusive: false }, false).exit).toBe(EXIT.finding);
    expect(judgeOracleCheck({ ok: false, findings: 0, inconclusive: true }, true).exit).toBe(EXIT.finding);
    expect(judgeOracleCheck({ ok: false, findings: 0, inconclusive: true }, false).exit).toBe(EXIT.cannotJudge);
  });
});

describe("exit table", () => {
  it("is the table docs/cli.md publishes", () => {
    expect(readFileSync(resolve("docs/cli.md"), "utf8")).toContain(formatExitTable());
  });

  it("prints a reason and the next commands", () => {
    expect(formatCannotJudge({ command: "trust", reason: "no GET returned a 2xx response", next: ["lockstep trust"] }))
      .toBe("lockstep trust cannot judge: no GET returned a 2xx response.\nNext:\n  lockstep trust\n");
  });
});

describe("serve banner", () => {
  it("says how to send the token instead of printing an assignment", () => {
    const banner = formatServeBanner({ name: "Resend", auth: "bearer", authScheme: { kind: "bearer" } }, "http://127.0.0.1:4517", "LOCKSTEP_TOKEN");
    expect(banner).not.toContain("token env LOCKSTEP_TOKEN=LOCKSTEP_TOKEN");
    expect(banner).toContain('auth: send header "Authorization: Bearer LOCKSTEP_TOKEN"');
    expect(serveAuthLine({ auth: "apiKey", authScheme: { kind: "apiKey", in: "header", name: "X-Api-Key" } }, "t")).toBe('auth: send header "X-Api-Key: t"');
    expect(serveAuthLine({ auth: "apiKey", authScheme: { kind: "apiKey", in: "query", name: "api_key" } }, "t")).toBe("auth: add ?api_key=t to each request");
    expect(formatServeBanner({ name: "Open", auth: "none" }, "http://x", "t")).not.toContain("LOCKSTEP_TOKEN");
  });
});
