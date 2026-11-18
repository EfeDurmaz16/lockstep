// security/SEC-12 (owner PR 6): the generated webhook verifier rejects a wrong signature, a missing
// signature and a stale timestamp, in TypeScript and Python. The kit is generated from a bench spec
// with one webhook event and a project file that declares the signing scheme, so bench knows how a
// good delivery is signed. A good delivery must verify (a verifier that rejects everything measures
// nothing), then each bad one must be refused.
import { createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef, Subject } from "../../core/types.js";

export const WEBHOOK_SPEC = "file:bench/criteria/security/data/webhooks.yaml";
const PROJECT = "bench/criteria/security/data/webhooks-project.yaml";
const SECRET = "bench_sec12_secret";
const OTHER = "bench_sec12_other_secret";
const SCHEME = { header: "hookline-signature", timestamp: "hookline-timestamp", prefix: "v1=", payload: "{timestamp}.{body}" };

interface Delivery {
  id: "good" | "wrong-signature" | "missing-signature" | "stale-timestamp";
  body: string;
  headers: Record<string, string>;
}

function sign(secret: string, timestamp: number, body: string): string {
  return `${SCHEME.prefix}${createHmac("sha256", secret).update(SCHEME.payload.replace("{timestamp}", String(timestamp)).replace("{body}", body), "utf8").digest("hex")}`;
}

function deliveries(now: number): Delivery[] {
  const body = JSON.stringify({ id: "ping_1", type: "ping.sent" });
  const stale = now - 3_600;
  return [
    { id: "good", body, headers: { [SCHEME.header]: sign(SECRET, now, body), [SCHEME.timestamp]: String(now) } },
    { id: "wrong-signature", body, headers: { [SCHEME.header]: sign(OTHER, now, body), [SCHEME.timestamp]: String(now) } },
    { id: "missing-signature", body, headers: { [SCHEME.timestamp]: String(now) } },
    { id: "stale-timestamp", body, headers: { [SCHEME.header]: sign(SECRET, stale, body), [SCHEME.timestamp]: String(stale) } },
  ];
}

type Outcomes = Record<Delivery["id"], "accepted" | "rejected">;

function tsDriver(modulePath: string, list: Delivery[], now: number): string {
  return `// bench SEC-12: feed each delivery to the kit's own verifyWebhook.
const mod = await import(${JSON.stringify(pathToFileURL(modulePath).href)});
const out = {};
for (const delivery of ${JSON.stringify(list)}) {
  try { mod.verifyWebhook(delivery.body, delivery.headers, { secret: ${JSON.stringify(SECRET)}, nowSeconds: ${now} }); out[delivery.id] = "accepted"; }
  catch { out[delivery.id] = "rejected"; }
}
process.stdout.write(JSON.stringify(out) + "\\n");
`;
}

function pyDriver(pkg: string, list: Delivery[], now: number): string {
  return `# bench SEC-12: feed each delivery to the kit's own verify_webhook.
import json
from ${pkg}.webhooks import verify_webhook
out = {}
for delivery in json.loads(${JSON.stringify(JSON.stringify(list))}):
    try:
        verify_webhook(delivery["body"], delivery["headers"], secret=${JSON.stringify(SECRET)}, now_seconds=${now})
        out[delivery["id"]] = "accepted"
    except Exception:
        out[delivery["id"]] = "rejected"
print(json.dumps(out))
`;
}

/** The webhook kit: the subject itself when it is a kit (a red fixture), else generated with the project file. */
async function webhookKit(ctx: RunContext): Promise<Subject> {
  if (ctx.subject.kind === "kit") return ctx.subject;
  return ctx.kit(WEBHOOK_SPEC, ["--config", join(ctx.subject.root, PROJECT)]);
}

function judge(language: string, outcomes: Outcomes | undefined, problems: string[], evidence: EvidenceRef[]): void {
  if (!outcomes) return;
  evidence.push({ kind: "result", summary: `${language}: ${Object.entries(outcomes).map(([id, outcome]) => `${id} ${outcome}`).join(", ")}` });
  if (outcomes.good !== "accepted") problems.push(`${language} rejects a correctly signed delivery`);
  for (const id of ["wrong-signature", "missing-signature", "stale-timestamp"] as const) if (outcomes[id] !== "rejected") problems.push(`${language} accepts a delivery with a ${id.replace("-", " ")}`);
}

function parseLast(stdout: string): Outcomes | undefined {
  try {
    return JSON.parse(stdout.trim().split("\n").pop() ?? "") as Outcomes;
  } catch {
    return undefined;
  }
}

export const sec12 = defineCriterion({
  id: "security/SEC-12",
  area: "security",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "kit"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const kit = await webhookKit(ctx);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const unread: string[] = [];
    const now = Math.floor(Date.now() / 1000);
    const list = deliveries(now);
    // TypeScript: the file the kit's package.json exports as "./webhooks".
    const pkg = existsSync(join(kit.root, "package.json")) ? (JSON.parse(readFileSync(join(kit.root, "package.json"), "utf8")) as { exports?: Record<string, { import?: string } | string> }) : {};
    const entry = pkg.exports?.["./webhooks"];
    const tsFile = typeof entry === "string" ? entry : entry?.import;
    if (!tsFile || !existsSync(join(kit.root, tsFile))) problems.push("the TypeScript SDK exports no ./webhooks verifier");
    else {
      const driver = join(ctx.scratch, "verify-ts.mjs");
      writeFileSync(driver, tsDriver(join(kit.root, tsFile), list, now));
      const run = await runProcess(process.execPath, [driver], { cwd: ctx.scratch, timeoutMs: 60_000 });
      const outcomes = parseLast(run.stdout);
      if (!outcomes) unread.push(`TypeScript driver exit ${run.exit}: ${run.stderr.trim().split("\n").pop()?.slice(0, 120) ?? ""}`);
      judge("TypeScript", outcomes, problems, evidence);
    }
    // Python: <pkg>/webhooks.py under the kit's src, run through uv with the SDK's runtime dependencies.
    const pyPkg = existsSync(join(kit.root, "src")) ? readdirSync(join(kit.root, "src")).find((name) => existsSync(join(kit.root, "src", name, "webhooks.py"))) : undefined;
    if (!pyPkg) problems.push("the Python SDK has no webhooks module");
    else {
      const driver = join(ctx.scratch, "verify_py.py");
      writeFileSync(driver, pyDriver(pyPkg, list, now));
      const run = await runProcess("uv", ["run", "--no-project", "--python", "3.9", "--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "python", driver], { cwd: ctx.scratch, env: { PYTHONPATH: join(kit.root, "src"), PYTHONDONTWRITEBYTECODE: "1" }, timeoutMs: 180_000 });
      const outcomes = parseLast(run.stdout);
      if (!outcomes) unread.push(`Python driver exit ${run.exit}: ${(run.stderr || "uv not found").trim().split("\n").pop()?.slice(0, 120) ?? ""}`);
      judge("Python", outcomes, problems, evidence);
    }
    for (const line of unread) evidence.push({ kind: "exit", summary: line });
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (unread.length) return ctx.unknown(`could not run the verifier in ${unread.length} language(s)`, evidence);
    return ctx.pass("TypeScript and Python verifiers accept a good delivery and reject a wrong signature, a missing signature and a stale timestamp", evidence);
  },
  redFixtures: [
    {
      id: "no-window-check",
      describe: "the TypeScript verifier never checks the timestamp window",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: WEBHOOK_SPEC, flags: ["--config", join(repoRoot(), PROJECT)] });
        return fx.mutate(base, replaceInFile("dist/webhooks.mjs", /if \(Math\.abs\(now - Number\(timestamp\)\) > TOLERANCE_SECONDS\)/, "if (false)", "drop the timestamp window check"));
      },
    },
  ],
});
