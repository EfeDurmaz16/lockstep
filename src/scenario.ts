// The scenario file's types, and its reader as a function that throws. There is one parser of the
// format: readScenarioFile in src/flows/authored.ts. This module is its face for callers that load
// a file before any spec is known (audit, diff) and must not run a file that is partly unreadable.
import { readScenarioFile } from "./flows/authored.js";

export interface ScenarioStep {
  id?: string;
  name?: string;
  operation: string;
  args?: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  cookies?: Record<string, string | number | boolean | undefined>;
  capture?: Record<string, string>;
  auth?: boolean;
  expect?: { status?: number };
  walkPages?: number;
}

export interface Scenario {
  id?: string;
  name: string;
  description?: string;
  auth?: boolean;
  ignore?: string[];
  steps: ScenarioStep[];
}

export interface ScenarioDoc {
  name?: string;
  token?: string;
  scenarios: Scenario[];
}

/** The scenarios of a file, read by the one reader. Throws the first problem that left a scenario out. */
export function parseScenarioDoc(text: string): ScenarioDoc {
  const read = readScenarioFile(text);
  if (read.fatal.length > 0) throw new Error(read.fatal[0]);
  return {
    ...(read.name !== undefined ? { name: read.name } : {}),
    ...(read.token !== undefined ? { token: read.token } : {}),
    scenarios: read.flows as Scenario[],
  };
}
