import { resolve } from "node:path";
import { startWidgetServer } from "../../examples/widget/server.js";
import { clientClassName } from "../legacy-emit/plan.js";
import { viewKitFiles } from "../kit/generate.js";
import { compare, formatReport, runHttp, runPython, runTs, type Step } from "../harness.js";
import { packageRoot } from "../project.js";
import { writeGenerated } from "../write.js";
import { loadOpenApi, writeJson } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

/** The Python lie demo CI runs: a clean Widget kit passes, the --python-lie kit is caught. */
export async function run(): Promise<void> {
  const server = await startWidgetServer(0);
  const spec = resolve(packageRoot(), "examples/widget/openapi.yaml");
  const ir = loadOpenApi(spec);
  const good = { files: viewKitFiles(ir) };
  const bad = { files: viewKitFiles(ir, { pythonLie: true }) };
  const goodDir = resolve("generated/widget-good");
  const badDir = resolve("generated/widget-lie");
  writeGenerated(goodDir, good.files);
  writeGenerated(badDir, bad.files);
  writeJson(resolve(goodDir, "ir.json"), ir);

  const created = await fetch(`${server.url}/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };

  const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
  if (!get) throw new Error("widget get missing");
  const steps: Step[] = [{ name: "get user", operationId: get.id, args: { id: created.id } }];

  const http = await runHttp(ir, steps, server.url);
  const ts = await runTs(resolve(goodDir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
  const pyGood = await runPython(resolve(goodDir, "sdk.py"), clientClassName(ir), ir, steps, server.url);
  const pyBad = await runPython(resolve(badDir, "sdk.py"), clientClassName(ir), ir, steps, server.url);

  const clean = compare(http, [...ts, ...pyGood], ir.schemas);
  const dirty = compare(http, [...ts, ...pyBad], ir.schemas);
  writeJson(resolve("generated/widget-lie/report.json"), { clean, dirty });
  process.stdout.write("clean run\n");
  process.stdout.write(formatReport(clean));
  process.stdout.write("\npython lie\n");
  process.stdout.write(formatReport(dirty));
  await server.close();
  if (clean.ok && !dirty.ok) {
    process.stdout.write("\ndetected the lie. repair is the good Python client.\n");
    return exitAfterOutput(0);
  }
  return exitAfterOutput(1);
}
