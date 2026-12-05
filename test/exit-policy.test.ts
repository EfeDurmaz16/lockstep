import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, formatCannotJudge, formatExitTable, judgeAdapt, judgeCheckScope, judgeEngine, judgeOracleCheck } from "../src/exit-policy.js";
import { formatServeBanner, serveAuthLine } from "../src/serve-banner.js";

describe("audit judgment", () => {
  it("is 0 when the engine judged and nothing fails the run", () => {
    expect(judgeEngine("audit", { result: "pass" })).toEqual({ exit: EXIT.ok });
  });

  it("is 1 when a finding fails the run", () => {
    expect(judgeEngine("audit", { result: "fail" })).toEqual({ exit: EXIT.finding });
  });

  it("is 2 with the engine's reason when no client could be loaded, and says how to get one that loads", () => {
    const judgment = judgeEngine("audit", { result: "cannot-judge", cannotJudge: "no configured client could be loaded (published-ts: Cannot find module)." });
    expect(judgment.exit).toBe(EXIT.cannotJudge);
    expect(judgment.cannotJudge?.command).toBe("audit");
    expect(judgment.cannotJudge?.reason).toBe("no configured client could be loaded (published-ts: Cannot find module)");
    expect(judgment.cannotJudge?.next[0]).toContain("lockstep adapt");
  });

  it("is 2 and asks for the token when the API needs one and none is set, or refuses the one it got", () => {
    const missing = judgeEngine("audit", { result: "cannot-judge", cannotJudge: "live audit configuration needs a token from ACME_TOKEN" });
    expect(missing.exit).toBe(EXIT.cannotJudge);
    expect(missing.cannotJudge?.next[0]).toContain("export LOCKSTEP_TOKEN=");
    const refused = judgeEngine("audit", { result: "cannot-judge", cannotJudge: "the target answered every request with 401 or 403: the credential is missing or wrong" });
    expect(refused.cannotJudge?.next[0]).toContain("export LOCKSTEP_TOKEN=");
  });

  it("is 2 and points at --base-url when nothing answers", () => {
    const judgment = judgeEngine("audit", { result: "cannot-judge", cannotJudge: "the target is unreachable: connect ECONNREFUSED 127.0.0.1:9" });
    expect(judgment.cannotJudge?.next[0]).toBe("check that --base-url is right and reachable from this machine");
  });

  it("is 2 and points at propose when the scenario source cannot be read", () => {
    const judgment = judgeEngine("audit", { result: "cannot-judge", cannotJudge: "scenarios ./scenarios: no such file or folder" });
    expect(judgment.cannotJudge?.next[0]).toContain("lockstep propose");
  });

  it("never reads a run that could not judge as a pass, with or without a reason", () => {
    const judgment = judgeEngine("audit", { result: "cannot-judge" });
    expect(judgment.exit).toBe(EXIT.cannotJudge);
    expect(judgment.cannotJudge?.reason).toBe("nothing was compared");
    expect(judgment.cannotJudge?.next.length).toBeGreaterThan(0);
  });
});

describe("trust judgment", () => {
  it("follows the engine: 0 on pass, 1 on a finding that fails the run", () => {
    expect(judgeEngine("trust", { result: "pass" })).toEqual({ exit: EXIT.ok });
    expect(judgeEngine("trust", { result: "fail" })).toEqual({ exit: EXIT.finding });
  });

  it("is 2 when every read is refused, and asks for a token", () => {
    const judgment = judgeEngine("trust", { result: "cannot-judge", cannotJudge: "the target answered every request with 401 or 403: the credential is missing or wrong" });
    expect(judgment.exit).toBe(EXIT.cannotJudge);
    expect(judgment.cannotJudge?.command).toBe("trust");
    expect(judgment.cannotJudge?.next).toEqual(["export LOCKSTEP_TOKEN=<a token for this API>", "lockstep trust --base-url <url>"]);
  });

  it("is 2 when no read got an HTTP response", () => {
    const judgment = judgeEngine("trust", { result: "cannot-judge", cannotJudge: "the target is unreachable: no answer" });
    expect(judgment.cannotJudge?.next[0]).toBe("check that --base-url is right and reachable from this machine");
  });

  it("reads a status, not the digits of a port, so a dead base URL on port 34011 or 40300 is not a token problem", () => {
    for (const command of ["audit", "trust"] as const) {
      for (const port of [34011, 40300]) {
        const judgment = judgeEngine(command, { result: "cannot-judge", cannotJudge: `the target is unreachable: connect ECONNREFUSED 127.0.0.1:${port}` });
        expect(judgment.cannotJudge!.next[0], `${command} ${port}`).toMatch(/--base-url/);
      }
    }
  });

  it("is 2 when nothing could be read without inventing an id, and points at audit", () => {
    const judgment = judgeEngine("trust", { result: "cannot-judge", cannotJudge: "nothing was judged" });
    expect(judgment.cannotJudge?.next.join("\n")).toContain("lockstep audit");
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

  it("names the credential the project's identity settings give the kit, not one from the title", () => {
    const harbor = { name: "Harbor", auth: "bearer" as const, authScheme: { kind: "bearer" as const } };
    expect(formatServeBanner(harbor, "http://x", "LOCKSTEP_TOKEN")).toContain("export HARBOR_API_KEY=LOCKSTEP_TOKEN");
    const tokenEnv = formatServeBanner(harbor, "http://x", "LOCKSTEP_TOKEN", { tokenEnv: "ACME_SECRET" });
    expect(tokenEnv).toContain("export ACME_SECRET=LOCKSTEP_TOKEN");
    expect(tokenEnv).not.toContain("HARBOR_API_KEY");
    expect(formatServeBanner(harbor, "http://x", "LOCKSTEP_TOKEN", { publish: { envPrefix: "ACME" } })).toContain("export ACME_API_KEY=LOCKSTEP_TOKEN");
  });

  it("names the credential a kit sends for a spec with no scheme, unless auth.fallback is none", () => {
    const open = { name: "Widget", auth: "none" as const };
    expect(formatServeBanner(open, "http://x", "t")).toContain("read WIDGET_API_KEY and send it as Authorization: Bearer <token> when it is set");
    expect(formatServeBanner(open, "http://x", "t", {}, { fallback: { header: "X-Key" } })).toContain("send it as X-Key: <token>");
    expect(formatServeBanner(open, "http://x", "t", {}, { fallback: "none" })).not.toContain("WIDGET_API_KEY");
  });
});

describe("judgeCheckScope", () => {
  const op = { operations: [{}] };
  it("cannot judge a spec with no operations, no webhooks and no omissions", () => {
    expect(judgeCheckScope({ name: "Shared", resources: [] })?.exit).toBe(EXIT.cannotJudge);
    expect(judgeCheckScope({ name: "Shared", resources: [{ operations: [] }] })?.cannotJudge?.reason).toContain("declares no operations and no webhooks");
  });
  it("leaves operations, webhooks-only and omissions-only specs to check", () => {
    expect(judgeCheckScope({ name: "A", resources: [op] })).toBeUndefined();
    expect(judgeCheckScope({ name: "W", resources: [], webhooks: { events: [{}] } })).toBeUndefined();
    expect(judgeCheckScope({ name: "O", resources: [], omitted: [{}] })).toBeUndefined();
  });
});

describe("reduced coverage", () => {
  it("adds exit 3 for reduced coverage beside 0, 1 and 2", () => {
    expect(EXIT).toEqual({ ok: 0, finding: 1, cannotJudge: 2, reducedCoverage: 3 });
  });
});
