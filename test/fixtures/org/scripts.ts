/**
 * Loads the recorded org fixtures (wirekit Scripts under test/fixtures/org) and starts recording servers for them.
 * `{{name}}` in a script is replaced by vars[name] (the GitHub API origin for Link headers). Every server is a real
 * node:http socket on loopback; nothing here replaces fetch.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startRecordingServer, type RecordingServer, type Script, type Step } from "../../../src/wirekit/index.js";
import { createRuntimeContext, type Endpoints, type RuntimeContext, type RuntimeOptions } from "../../../src/runtime/index.js";

export const ORG_FIXTURES = resolve("test/fixtures/org");

export function orgScript(name: string, vars: Record<string, string> = {}): Script {
  let text = readFileSync(join(ORG_FIXTURES, name), "utf8");
  for (const [key, value] of Object.entries(vars)) text = text.split(`{{${key}}}`).join(value);
  return JSON.parse(text) as Script;
}

/** Steps of every script in order; the fallback of the last script that has one. */
export function mergeScripts(...scripts: Script[]): Script {
  const steps: Step[] = scripts.flatMap((script) => script.steps);
  const fallback = [...scripts].reverse().find((script) => script.fallback)?.fallback;
  return { steps, ...(fallback ? { fallback } : {}) };
}

export async function serve(script: Script): Promise<RecordingServer> {
  const server = await startRecordingServer();
  server.load(script);
  return server;
}

/** Every registry endpoint pointed at one loopback server, as production paths sit under their own roots. */
export function registryEndpoints(url: string): Partial<Endpoints> {
  return { depsDev: url, npm: url, pypi: url, goProxy: url, maven: `${url}/maven2`, rubygems: url, nuget: url, packagist: url, packagistWeb: url };
}

/** A runtime context whose service roots are loopback servers and whose cache is a fresh temp dir. */
export function loopbackContext(endpoints: Partial<Endpoints>, extra: RuntimeOptions = {}): RuntimeContext {
  const cacheDir = extra.cacheDir ?? mkdtempSync(join(tmpdir(), "lockstep-org-test-"));
  return createRuntimeContext({ processEnv: {}, cacheDir, endpoints, ...extra });
}
