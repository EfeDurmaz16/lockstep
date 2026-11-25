// The scenario file: its shape and its reader. A scenario is run as an authored flow
// (src/flows/authored.ts reads the same document for the engine).
import { parseYaml } from "./source/yaml.js";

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

export function parseScenarioDoc(text: string): ScenarioDoc {
  const raw = (text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text)) as ScenarioDoc;
  if (!raw || !Array.isArray(raw.scenarios)) throw new Error("scenario file needs a scenarios array");
  const scenarioIds = new Set<string>();
  for (const scenario of raw.scenarios) {
    if (!scenario || typeof scenario.name !== "string" || !scenario.name.trim()) {
      throw new Error("every scenario needs a nonempty name string");
    }
    if (!Array.isArray(scenario.steps)) throw new Error(`scenario ${scenario.name} needs a steps array`);
    if (scenario.id !== undefined) {
      if (typeof scenario.id !== "string" || !scenario.id.trim()) {
        throw new Error(`scenario ${scenario.name} id must be a nonempty string`);
      }
      if (scenarioIds.has(scenario.id)) throw new Error(`duplicate scenario id ${scenario.id}`);
      scenarioIds.add(scenario.id);
    }
    const stepIds = new Set<string>();
    for (const step of scenario.steps) {
      if (!step || step.id === undefined) continue;
      if (typeof step.id !== "string" || !step.id.trim()) {
        throw new Error(`scenario ${scenario.name} step id must be a nonempty string`);
      }
      if (stepIds.has(step.id)) throw new Error(`duplicate step id ${step.id} in scenario ${scenario.name}`);
      stepIds.add(step.id);
    }
  }
  return raw;
}
