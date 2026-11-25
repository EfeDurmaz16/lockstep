import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseOpenApi, generateSurfaces } from "./compat.js";
import { clientClassName } from "../../src/legacy-emit/plan.js";
import { writeGenerated } from "../../src/write.js";
import { compare, formatReport, runHttp, runPython, runTs, type Step } from "../../src/harness.js";
import { startWidgetServer } from "../../examples/widget/server.js";
import { CLIENT_MUTATIONS, mutatePy, mutateTs, type ClientMutation } from "../../src/mutate.js";
import { readFileSync } from "node:fs";

export interface MutationTrial {
  kind: ClientMutation;
  language: "ts" | "py";
  detected: boolean;
  cause?: string;
  expected: "detect";
}

export interface DriftReport {
  hypothesis: string;
  mutations_introduced: number;
  mutations_detected: number;
  mutations_missed: number;
  false_positives: number;
  clean_ok: boolean;
  trials: MutationTrial[];
  conclusion: string;
  action: string;
}

async function widgetSteps(): Promise<{
  ir: ReturnType<typeof parseOpenApi>;
  steps: Step[];
  baseUrl: string;
  close: () => Promise<void>;
  goodTs: string;
  goodPy: string;
  className: string;
  goodDir: string;
}> {
  const spec = resolve("examples/widget/openapi.yaml");
  const ir = parseOpenApi(spec, readFileSync(spec, "utf8"));
  const files = generateSurfaces(ir).files;
  const goodDir = resolve("experiments/generation/out/widget-drift-good");
  writeGenerated(goodDir, files);
  const server = await startWidgetServer(0);
  const created = await fetch(`${server.url}/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };
  const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
  if (!get) throw new Error("widget get missing");
  return {
    ir,
    steps: [{ name: "get user", operationId: get.id, args: { id: created.id } }],
    baseUrl: server.url,
    close: server.close,
    goodTs: files["sdk.ts"] ?? "",
    goodPy: files["sdk.py"] ?? "",
    className: clientClassName(ir),
    goodDir,
  };
}

export async function runDriftLab(): Promise<DriftReport> {
  const ctx = await widgetSteps();
  const http = await runHttp(ctx.ir, ctx.steps, ctx.baseUrl);
  const tsGood = await runTs(resolve(ctx.goodDir, "sdk.ts"), ctx.className, ctx.ir, ctx.steps, ctx.baseUrl);
  const pyGood = await runPython(resolve(ctx.goodDir, "sdk.py"), ctx.className, ctx.ir, ctx.steps, ctx.baseUrl);
  const clean = compare(http, [...tsGood, ...pyGood], ctx.ir.schemas);

  const trials: MutationTrial[] = [];
  for (const kind of CLIENT_MUTATIONS) {
    for (const language of ["ts", "py"] as const) {
      const dirtyDir = resolve("experiments/generation", `widget-mut-${language}-${kind}`);
      mkdirSync(dirtyDir, { recursive: true });
      if (language === "ts") {
        writeFileSync(resolve(dirtyDir, "sdk.ts"), mutateTs(ctx.goodTs, kind));
        const observed = await runTs(resolve(dirtyDir, "sdk.ts"), ctx.className, ctx.ir, ctx.steps, ctx.baseUrl);
        const report = compare(http, observed, ctx.ir.schemas);
        trials.push({
          kind,
          language,
          detected: !report.ok,
          cause: report.mismatches[0]?.cause,
          expected: "detect",
        });
      } else {
        writeFileSync(resolve(dirtyDir, "sdk.py"), mutatePy(ctx.goodPy, kind));
        const observed = await runPython(resolve(dirtyDir, "sdk.py"), ctx.className, ctx.ir, ctx.steps, ctx.baseUrl);
        const report = compare(http, observed, ctx.ir.schemas);
        trials.push({
          kind,
          language,
          detected: !report.ok,
          cause: report.mismatches[0]?.cause,
          expected: "detect",
        });
      }
    }
  }

  await ctx.close();

  const detected = trials.filter((trial) => trial.detected).length;
  const missed = trials.filter((trial) => !trial.detected).length;
  const report: DriftReport = {
    hypothesis: "Client mutations that change JSON bodies or fail the request are visible to HTTP-vs-client compare.",
    mutations_introduced: trials.length,
    mutations_detected: detected,
    mutations_missed: missed,
    false_positives: clean.ok ? 0 : 1,
    clean_ok: clean.ok,
    trials,
    conclusion: missed
      ? `Detected ${detected}/${trials.length}. Missed: ${trials.filter((t) => !t.detected).map((t) => `${t.language}:${t.kind}`).join(", ")}.`
      : `Detected ${detected}/${trials.length} client mutations. Clean clients still agree with HTTP.`,
    action: missed
      ? "Misses are mutations that still return the same JSON (or fail both sides the same way). Add schema or request-shape checks for those."
      : "Keep HTTP equality as the oracle for body-transform lies.",
  };
  mkdirSync(resolve("experiments/drift"), { recursive: true });
  writeFileSync(resolve("experiments/drift/report.json"), JSON.stringify(report, null, 2) + "\n");
  writeFileSync(
    resolve("experiments/drift/REPORT.md"),
    [
      "# Drift lab",
      "",
      `Hypothesis: ${report.hypothesis}`,
      "",
      `| Metric | Value |`,
      `| --- | --- |`,
      `| Clean clients | ${report.clean_ok ? "PASS" : "FAIL"} |`,
      `| Mutations introduced | ${report.mutations_introduced} |`,
      `| Detected | ${report.mutations_detected} |`,
      `| Missed | ${report.mutations_missed} |`,
      `| False positives | ${report.false_positives} |`,
      "",
      "## Trials",
      "",
      ...report.trials.map((trial) => `- ${trial.language} ${trial.kind}: ${trial.detected ? "detected" : "missed"}${trial.cause ? ` (${trial.cause})` : ""}`),
      "",
      `Conclusion: ${report.conclusion}`,
      "",
      `Action: ${report.action}`,
      "",
      "Clean report:",
      "",
      "```",
      formatReport(clean).trim(),
      "```",
      "",
    ].join("\n"),
  );
  return report;
}
