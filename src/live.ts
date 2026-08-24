import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseOpenApi } from "./parse.js";
import { clientClassName, generateSurfaces } from "./generate.js";
import { writeGenerated } from "./write.js";
import { compare, runHttp, runPython, runTs, type Step } from "./harness.js";
import { operationRef, type ApiIR, type Operation } from "./ir.js";

export interface LiveCase {
  id: string;
  name: string;
  spec: string;
  baseUrl: string;
  pick: (ir: ApiIR) => Step | undefined;
}

function findOp(ir: ApiIR, pred: (op: Operation) => boolean): Operation | undefined {
  for (const resource of ir.resources) {
    const op = resource.operations.find(pred);
    if (op) return op;
  }
  return undefined;
}

export const LIVE_CASES: LiveCase[] = [
  {
    id: "httpbin",
    name: "httpbin GET /get",
    spec: "experiments/corpus/snapshots/httpbin.json",
    baseUrl: "https://httpbin.org/",
    pick: (ir) => {
      const op = findOp(ir, (item) => item.method === "get" && item.path.replace(/\/$/, "") === "/get");
      return op ? { name: "get", operationId: operationRef(ir, op), args: {} } : undefined;
    },
  },
  {
    id: "jsonplaceholder",
    name: "JSONPlaceholder GET /posts/1",
    spec: "experiments/corpus/snapshots/jsonplaceholder.yaml",
    baseUrl: "https://jsonplaceholder.typicode.com/",
    pick: (ir) => {
      const op = findOp(ir, (item) => item.method === "get" && item.path.includes("/posts/") && item.pathParams.length === 1);
      if (!op) return undefined;
      const name = op.pathParams[0]?.name ?? "id";
      return { name: "get post", operationId: operationRef(ir, op), args: { [name]: 1 } };
    },
  },
  {
    id: "pokeapi",
    name: "PokeAPI pokemon 1",
    spec: "experiments/corpus/snapshots/pokeapi.yaml",
    baseUrl: "https://pokeapi.co/",
    pick: (ir) => {
      const op = findOp(ir, (item) => item.method === "get" && /pokemon/.test(item.path) && item.pathParams.length >= 1);
      if (!op) return undefined;
      const args: Record<string, unknown> = {};
      for (const param of op.pathParams) args[param.name] = "1";
      return { name: "get pokemon", operationId: operationRef(ir, op), args };
    },
  },
  {
    id: "open-meteo",
    name: "Open-Meteo forecast",
    spec: "experiments/corpus/snapshots/open-meteo.yaml",
    baseUrl: "https://api.open-meteo.com/",
    pick: (ir) => {
      const op = findOp(ir, (item) => item.method === "get" && item.path.includes("forecast"));
      if (!op) return undefined;
      return {
        name: "forecast",
        operationId: operationRef(ir, op),
        args: {},
        query: { latitude: 52.52, longitude: 13.41 },
      };
    },
  },
  {
    id: "petstore3",
    name: "Petstore 3 GET /pet/1",
    spec: "experiments/corpus/snapshots/petstore3.json",
    baseUrl: "https://petstore3.swagger.io/api/v3/",
    pick: (ir) => {
      const op = findOp(ir, (item) => item.method === "get" && item.path === "/pet/{petId}");
      return op ? { name: "get pet", operationId: operationRef(ir, op), args: { petId: 1 } } : undefined;
    },
  },
];

export interface LiveResult {
  id: string;
  name: string;
  generated: boolean;
  compiled: boolean;
  executed: boolean;
  http_ok: boolean;
  ts_ok: boolean;
  py_ok: boolean;
  conformant: boolean;
  detail: string;
}

export async function runLiveLab(root = process.cwd()): Promise<LiveResult[]> {
  mkdirSync(resolve(root, "experiments/live"), { recursive: true });
  const results: LiveResult[] = [];
  for (const live of LIVE_CASES) {
    const specPath = resolve(root, live.spec);
    try {
      if (!existsSync(specPath)) {
        results.push({
          id: live.id,
          name: live.name,
          generated: false,
          compiled: false,
          executed: false,
          http_ok: false,
          ts_ok: false,
          py_ok: false,
          conformant: false,
          detail: "snapshot missing; run campaign first",
        });
        continue;
      }
      const ir = parseOpenApi(live.spec, readFileSync(specPath, "utf8"));
      const step = live.pick(ir);
      if (!step) {
        results.push({
          id: live.id,
          name: live.name,
          generated: true,
          compiled: false,
          executed: false,
          http_ok: false,
          ts_ok: false,
          py_ok: false,
          conformant: false,
          detail: "no matching GET operation in IR",
        });
        continue;
      }
      const files = generateSurfaces(ir, { sanitizeIds: true });
      const dir = resolve(root, "experiments/generation", `${live.id}-live`);
      writeGenerated(dir, files.files);
      const className = clientClassName(ir);
      const steps = [step];
      const http = await runHttp(ir, steps, live.baseUrl);
      const ts = await runTs(resolve(dir, "sdk.ts"), className, ir, steps, live.baseUrl);
      const py = await runPython(resolve(dir, "sdk.py"), className, ir, steps, live.baseUrl);
      const report = compare(http, [...ts, ...py], ir.schemas);
      results.push({
        id: live.id,
        name: live.name,
        generated: true,
        compiled: true,
        executed: true,
        http_ok: Boolean(http[0]?.ok),
        ts_ok: Boolean(ts[0]?.ok),
        py_ok: Boolean(py[0]?.ok),
        conformant: report.ok,
        detail: (report.mismatches[0]?.cause
          ?? (!http[0]?.ok ? `http: ${http[0]?.error ?? String(http[0]?.status)}` : "HTTP/TS/Python agreed")).slice(0, 180),
      });
    } catch (error) {
      results.push({
        id: live.id,
        name: live.name,
        generated: false,
        compiled: false,
        executed: false,
        http_ok: false,
        ts_ok: false,
        py_ok: false,
        conformant: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  writeFileSync(resolve(root, "experiments/live/report.json"), JSON.stringify(results, null, 2) + "\n");
  writeFileSync(
    resolve(root, "experiments/live/REPORT.md"),
    [
      "# Live HTTP lab",
      "",
      "Public APIs only. No stolen credentials.",
      "",
      "| API | Generated | HTTP | TS | Python | Conformant | Detail |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...results.map((row) =>
        `| ${row.name} | ${row.generated ? "yes" : "no"} | ${row.http_ok ? "ok" : "fail"} | ${row.ts_ok ? "ok" : "fail"} | ${row.py_ok ? "ok" : "fail"} | ${row.conformant ? "yes" : "no"} | ${row.detail.replace(/\|/g, "/")} |`,
      ),
      "",
    ].join("\n"),
  );
  return results;
}
