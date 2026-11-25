// The audit folder: what is written, who owns the directory, and what may never be in it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditJson, loadAuditConfig, runAudit, writeAuditFolder, type AuditConfig } from "../src/audit.js";
import { isFinding, makeFinding } from "../src/findings/fingerprint.js";
import type { Finding } from "../src/findings/types.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { CANARY, auditRuntime, quietRun } from "./fixtures/audit-engine/support.js";

const SPEC = ["openapi: 3.0.3", "info: { title: Output Hygiene, version: '1' }", "paths: {}", ""].join("\n");
const CONFIG: AuditConfig = { name: "Output Hygiene", mode: "static", spec: "openapi.yaml" };

function runtimeOf(root: string): RuntimeContext {
  return createRuntimeContext({ cwd: root, processEnv: {}, cacheDir: join(root, "cache") });
}

function finding(excerpt: string, anchors: string[] = ["body:total"]): Finding {
  return makeFinding({
    code: "LS-DEC-VALUE-CHANGED", tool: "audit", kind: "value-changed", claim: "A returned value differs from the value on the wire on GET /v1/orders/{id} (at /total): expected 1200, observed \"1200\".",
    blame: "sdk", subject: "sdk:npm:acme", operationKey: "GET /v1/orders/{id}",
    evidence: [{ class: "executed-wire", source: "sdk:npm:acme", excerpt }], severity: "high", confidence: "high", anchors,
    repro: { curl: "curl -H \"Authorization: Bearer $LOCKSTEP_TOKEN\" \"$LOCKSTEP_BASE_ORIGIN/v1/orders/ord_1\"" },
  });
}

describe("audit output hygiene", () => {
  it("writes report.json, REPORT.md, report.html and repro/, removes stale files, and names the config by a portable path", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-output-"));
    const specPath = join(root, "openapi.yaml");
    const configPath = join(root, "customer audit's.yaml");
    const out = join(root, "out");
    writeFileSync(specPath, SPEC);
    writeFileSync(configPath, ["name: Output Hygiene", "mode: static", "spec: ./openapi.yaml", ""].join("\n"));
    const config = loadAuditConfig(configPath);
    const one = finding("GET /v1/orders/ord_1 -> HTTP 200 application/json");
    writeAuditFolder(out, quietRun(config, {}, { result: "fail", ok: false, findings: [one], gating: [one.fingerprint] }), runtimeOf(root));
    for (const folder of ["findings", "traces", "repro"]) {
      mkdirSync(join(out, folder), { recursive: true });
      writeFileSync(join(out, folder, "stale.txt"), "stale\n");
    }

    writeAuditFolder(out, quietRun(config), runtimeOf(root));

    expect(readdirSync(out).sort()).toEqual([".lockstep-audit.json", "REPORT.md", "report.html", "report.json", "repro"]);
    expect(readdirSync(join(out, "repro"))).toEqual(["audit.sh"]);
    const reproduce = readFileSync(join(out, "repro", "audit.sh"), "utf8");
    const hint = basename(configPath).replaceAll("'", `'\\''`);
    expect(reproduce).toContain(`CONFIG='${hint}'`);
    expect(reproduce).not.toContain(root);
    expect(reproduce).toContain("lockstep audit --config \"$CONFIG\" --base-url \"$BASE\"");
    expect(reproduce).not.toMatch(/--token\b/);
  });

  it("writes one repro file per finding that fails the audit, with the curl and no token value", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-repro-"));
    const out = join(root, "out");
    const gate = finding("GET /v1/orders/ord_1 -> HTTP 200 application/json");
    const advisory = finding("advisory", ["body:other"]);
    writeAuditFolder(out, quietRun(CONFIG, {}, { result: "fail", ok: false, findings: [gate, advisory], gating: [gate.fingerprint] }), runtimeOf(root));
    expect(readdirSync(join(out, "repro")).sort()).toEqual(["01-ls-dec-value-changed.md", "audit.sh"]);
    const text = readFileSync(join(out, "repro", "01-ls-dec-value-changed.md"), "utf8");
    expect(text).toContain(gate.fingerprint);
    expect(text).toContain("$LOCKSTEP_TOKEN");
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as { schema: string; findings: unknown[]; gating: string[]; exit: number };
    expect(report.schema).toBe("lockstep.audit/v2");
    expect(report.findings).toHaveLength(2);
    expect(report.findings.every(isFinding)).toBe(true);
    expect(report.gating).toEqual([gate.fingerprint]);
    expect(report.exit).toBe(1);
  });

  it("refuses to clean a non-empty directory Lockstep does not own", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-unowned-"));
    const out = join(root, "project");
    const unrelated = join(out, "ci", "keep.txt");
    mkdirSync(join(out, "ci"), { recursive: true });
    writeFileSync(unrelated, "keep\n");
    expect(() => writeAuditFolder(out, quietRun(CONFIG), runtimeOf(root))).toThrow(/no Lockstep ownership marker/);
    expect(readFileSync(unrelated, "utf8")).toBe("keep\n");
    expect(readdirSync(root).filter((name) => name.startsWith(".project.tmp-"))).toEqual([]);
  });

  it("does not infer output ownership from files that look like an audit folder", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-lookalike-"));
    const out = join(root, "unowned-report");
    const files = ["report.json", "REPORT.md", "report.html", "keep-user-data.txt"];
    mkdirSync(out);
    for (const name of files) writeFileSync(join(out, name), `unrelated ${name}\n`);
    expect(() => writeAuditFolder(out, quietRun(CONFIG), runtimeOf(root))).toThrow(/no Lockstep ownership marker/);
    for (const name of files) expect(readFileSync(join(out, name), "utf8")).toBe(`unrelated ${name}\n`);
  });

  it("rejects token environment names that are unsafe in a shell script", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-token-env-"));
    writeFileSync(join(root, "openapi.yaml"), SPEC);
    writeFileSync(join(root, "lockstep.yaml"), ["name: Output Hygiene", "mode: static", "spec: ./openapi.yaml", 'tokenEnv: "TOKEN}; touch injected; #"', ""].join("\n"));
    expect(() => loadAuditConfig(join(root, "lockstep.yaml"))).toThrow(/shell-safe environment variable name/);
  });

  it("rejects scalar redaction key configuration instead of silently disabling it", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-redact-config-"));
    writeFileSync(join(root, "openapi.yaml"), SPEC);
    writeFileSync(join(root, "lockstep.yaml"), ["name: Output Hygiene", "mode: static", "spec: ./openapi.yaml", "redactExtraKeys: email", ""].join("\n"));
    expect(() => loadAuditConfig(join(root, "lockstep.yaml"))).toThrow(/redactExtraKeys must be an array of non-empty strings/);
  });

  it("rejects live.allowWrites that is not a list of hosts", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-allow-config-"));
    writeFileSync(join(root, "openapi.yaml"), SPEC);
    writeFileSync(join(root, "lockstep.yaml"), ["name: Output Hygiene", "mode: live", "spec: ./openapi.yaml", "live:", "  allowWrites: true", ""].join("\n"));
    expect(() => loadAuditConfig(join(root, "lockstep.yaml"))).toThrow(/live\.allowWrites must be an array of host names/);
    writeFileSync(join(root, "lockstep.yaml"), ["name: Output Hygiene", "mode: live", "spec: ./openapi.yaml", "live:", "  allowWrites: [sandbox.example.test]", ""].join("\n"));
    expect(loadAuditConfig(join(root, "lockstep.yaml")).live).toEqual({ allowWrites: ["sandbox.example.test"] });
  });

  it("keeps the previous bundle and removes staging when a rewrite is refused", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-atomic-"));
    const out = join(root, "out");
    const runtime = runtimeOf(root);
    writeAuditFolder(out, quietRun(CONFIG), runtime);
    const previous = readFileSync(join(out, "report.json"), "utf8");
    // The secret is longer than a finding excerpt may be cut to, so it cannot be told apart and taken out once clipped text holds part of it.
    const secret = `${CANARY}-not-redactable`;
    const leaking = { ...runtime, creds: { ...runtime.creds, redact: (text: string) => text, contains: (text: string) => text.includes(secret) } };
    const leak = finding(`token=${secret}`);
    expect(() => writeAuditFolder(out, quietRun(CONFIG, {}, { result: "fail", ok: false, findings: [leak], gating: [leak.fingerprint] }), leaking)).toThrow(/holds a registered secret/);
    expect(readFileSync(join(out, "report.json"), "utf8")).toBe(previous);
    expect(readdirSync(root).filter((name) => name.startsWith(".out.tmp-"))).toEqual([]);
  });

  it("takes a registered secret out of every written file", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-canary-"));
    const out = join(root, "out");
    const runtime = runtimeOf(root);
    runtime.creds.add("LOCKSTEP_TOKEN", CANARY, { from: "env" });
    const leak = finding(`GET /v1/orders -> the API echoed Bearer ${CANARY}`);
    writeAuditFolder(out, quietRun(CONFIG, {}, { result: "fail", ok: false, findings: [leak], gating: [leak.fingerprint], notes: [`a note with ${CANARY}`] }), runtime);
    for (const name of ["report.json", "REPORT.md", "report.html", join("repro", "audit.sh"), join("repro", "01-ls-dec-value-changed.md")]) {
      expect(readFileSync(join(out, name), "utf8"), name).not.toContain(CANARY);
    }
    expect(readFileSync(join(out, "report.json"), "utf8")).toContain("[REDACTED]");
  });

  it("blanks the excerpt of a finding that names a key listed in redactExtraKeys", () => {
    const config: AuditConfig = { ...CONFIG, redactExtraKeys: ["email"] };
    const named = finding('{"id":"cus_1","email":"ada@example.com"}');
    const other = finding('{"id":"ord_1","total":1200}', ["body:id"]);
    const json = auditJson(quietRun(config, {}, { result: "fail", ok: false, findings: [named, other], gating: [named.fingerprint] })) as { findings: Finding[] };
    expect(JSON.stringify(json.findings[0])).not.toContain("ada@example.com");
    expect(json.findings[0]!.evidence[0]!.excerpt).toMatch(/REDACTED/);
    expect(json.findings[0]!.fingerprint).toBe(named.fingerprint);
    expect(json.findings[1]!.evidence[0]!.excerpt).toBe('{"id":"ord_1","total":1200}');
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-extra-keys-"));
    writeAuditFolder(join(root, "out"), quietRun(config, {}, { result: "fail", ok: false, findings: [named], gating: [named.fingerprint] }), runtimeOf(root));
    for (const name of ["report.json", "REPORT.md", "report.html"]) expect(readFileSync(join(root, "out", name), "utf8"), name).not.toContain("ada@example.com");
  });

  it("cannot judge a spec whose operations are omitted, before anything is generated or sent, and leaves nothing behind", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-omitted-"));
    const specPath = join(root, "openapi.yaml");
    writeFileSync(specPath, ["openapi: 3.1.0", "info: { title: Range, version: '1' }", "paths:", "  /jobs:", "    post:", "      operationId: createJob", "      responses:", "        '2XX': { description: accepted }", ""].join("\n"));
    const runtime = auditRuntime(root);
    const audit = await runAudit({ name: "Range", mode: "static", spec: specPath }, { out: join(root, "out") }, runtime);
    expect(audit.verdict.result).toBe("cannot-judge");
    expect(audit.verdict.cannotJudge).toMatch(/omitted|no operations/);
    expect(audit.verdict.run.requests.sent).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "out", "report.json"), "utf8"))).toMatchObject({ result: "cannot-judge", exit: 2, findings: [] });
    await runtime.workspace.dispose();
    const scratch = join(runtime.workspace.root, "scratch");
    expect(existsSync(scratch) ? readdirSync(scratch) : []).toEqual([]);
  });

  it("uses the run clock for the audit date", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-date-"));
    writeFileSync(join(root, "openapi.yaml"), SPEC);
    const runtime = createRuntimeContext({ cwd: root, processEnv: {}, cacheDir: join(root, "cache"), now: () => new Date("2031-04-05T23:59:58.000Z") });
    const audit = await runAudit({ name: "Output Hygiene", mode: "static", spec: join(root, "openapi.yaml") }, {}, runtime);
    expect(audit.date).toBe("2031-04-05");
    await runtime.workspace.dispose();
  });
});
