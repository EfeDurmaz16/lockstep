import { resolve } from "node:path";
import { planCheck } from "../engine/plan.js";
import { runCheck } from "../engine/run.js";
import { viewKitFiles } from "../kit/generate.js";
import { packageRoot } from "../project.js";
import type { RuntimeContext } from "../runtime/context.js";
import { exitCodeOf, formatVerdict } from "../verdict/verdict.js";
import type { Verdict } from "../verdict/types.js";
import { writeGenerated } from "../write.js";
import type { CommandContext } from "./registry.js";
import { loadOpenApi, writeJson } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

/** The subjects the demo judges: the lie is planted in the Python client, the TypeScript client is the clean neighbor. */
const SUBJECTS = ["ts", "python"] as const;

async function checkKit(spec: string, cwd: string, kit: string, runtime: RuntimeContext): Promise<Verdict | string> {
  const options = { spec, cwd, kit, subjects: SUBJECTS, tool: "check" as const };
  const plan = await planCheck(options, runtime);
  return "cannotJudge" in plan ? plan.cannotJudge : runCheck(plan, options, runtime);
}

/**
 * The Python lie demo CI runs: `check` passes a clean Widget kit, and fails the kit generated with
 * --python-lie (its Python client returns a user whose email it blanked) with a finding against the
 * Python SDK.
 */
export async function run({ runtime }: CommandContext): Promise<void> {
  const spec = resolve(packageRoot(), "examples/widget/openapi.yaml");
  const ir = loadOpenApi(spec);
  const cwd = process.cwd();
  const goodDir = resolve(cwd, "generated/widget-good");
  const badDir = resolve(cwd, "generated/widget-lie");
  writeGenerated(goodDir, viewKitFiles(ir));
  writeGenerated(badDir, viewKitFiles(ir, { pythonLie: true }));

  let clean: Verdict | string;
  let dirty: Verdict | string;
  try {
    clean = await checkKit(spec, cwd, goodDir, runtime);
    dirty = await checkKit(spec, cwd, badDir, runtime);
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
  writeJson(resolve(badDir, "report.json"), { clean, dirty });
  for (const [title, verdict] of [["clean run", clean], ["python lie", dirty]] as const) {
    process.stdout.write(`${title}\n${typeof verdict === "string" ? `cannot judge: ${verdict}\n` : formatVerdict(verdict)}\n`);
  }
  if (typeof clean === "string" || typeof dirty === "string") return exitAfterOutput(1);
  const caught = dirty.findings.filter((finding) => dirty.gating.includes(finding.fingerprint) && finding.subject === "sdk:python");
  if (exitCodeOf(clean) === 0 && caught.length > 0) {
    process.stdout.write(`detected the lie: ${caught[0]!.code} ${caught[0]!.claim}\nrepair is the good Python client.\n`);
    return exitAfterOutput(0);
  }
  return exitAfterOutput(1);
}
