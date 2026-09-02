import {
  corpusPolicySha256,
  sha256Bytes,
  sha256Canonical,
  type CorpusGate,
  type CorpusQuarantine,
  type CorpusRegistry,
  type CorpusStage,
} from "./corpus-registry.js";
import { atomicWriteGenerated, readRegularFileWithin } from "./safe-write.js";

export interface CorpusPolicyEntry {
  id: string;
  gate: CorpusGate;
  quarantine?: CorpusQuarantine;
}

export interface CorpusPolicyStageLock {
  sha256: string;
  entries: CorpusPolicyEntry[];
}

export interface CorpusPolicyLock {
  format: 1;
  dataset: string;
  stages: Record<CorpusStage, CorpusPolicyStageLock>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function rejectUnknown(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const known = new Set(allowed);
  const extra = Object.keys(value).find((key) => !known.has(key));
  if (extra) throw new Error(`${label} has unknown field ${extra}`);
}

function parseStage(value: unknown, label: string): CorpusPolicyStageLock {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  rejectUnknown(value, ["sha256", "entries"], label);
  const sha256 = requiredString(value.sha256, `${label}.sha256`);
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`${label}.sha256 must be a lowercase SHA-256 digest`);
  if (!Array.isArray(value.entries)) throw new Error(`${label}.entries must be an array`);
  const ids = new Set<string>();
  const entries = value.entries.map((item, index): CorpusPolicyEntry => {
    const entryLabel = `${label}.entries[${index}]`;
    if (!isRecord(item)) throw new Error(`${entryLabel} must be an object`);
    rejectUnknown(item, ["id", "gate", "quarantine"], entryLabel);
    const id = requiredString(item.id, `${entryLabel}.id`);
    if (ids.has(id)) throw new Error(`${label} has duplicate id ${id}`);
    ids.add(id);
    if (item.gate !== "required" && item.gate !== "quarantine") throw new Error(`${entryLabel}.gate is invalid`);
    let quarantine: CorpusQuarantine | undefined;
    if (item.quarantine !== undefined) {
      if (!isRecord(item.quarantine)) throw new Error(`${entryLabel}.quarantine must be an object`);
      rejectUnknown(item.quarantine, ["reason", "evidence"], `${entryLabel}.quarantine`);
      quarantine = {
        reason: requiredString(item.quarantine.reason, `${entryLabel}.quarantine.reason`),
        ...(item.quarantine.evidence === undefined
          ? {}
          : { evidence: requiredString(item.quarantine.evidence, `${entryLabel}.quarantine.evidence`) }),
      };
    }
    if ((item.gate === "quarantine") !== Boolean(quarantine)) {
      throw new Error(`${entryLabel} must bind quarantine metadata exactly when gate is quarantine`);
    }
    return { id, gate: item.gate, ...(quarantine ? { quarantine } : {}) };
  });
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (sha256 !== sha256Canonical(entries)) throw new Error(`${label}.sha256 does not match its entries`);
  return { sha256, entries };
}

function stageEntries(registry: CorpusRegistry, stage: CorpusStage): CorpusPolicyEntry[] {
  return registry.specs.map((spec) => ({
    id: spec.id,
    gate: spec.gates[stage],
    ...(spec.quarantine[stage] ? { quarantine: spec.quarantine[stage] } : {}),
  }));
}

export function currentCorpusPolicyLock(registry: CorpusRegistry): CorpusPolicyLock {
  const compileEntries = stageEntries(registry, "compile");
  const localConformanceEntries = stageEntries(registry, "localConformance");
  return {
    format: 1,
    dataset: registry.dataset,
    stages: {
      compile: { sha256: corpusPolicySha256(registry, "compile"), entries: compileEntries },
      localConformance: {
        sha256: corpusPolicySha256(registry, "localConformance"),
        entries: localConformanceEntries,
      },
    },
  };
}

export function parseCorpusPolicyLock(registry: CorpusRegistry, text: string): CorpusPolicyLock {
  const value = JSON.parse(text) as unknown;
  if (!isRecord(value) || value.format !== 1) throw new Error("corpus policy lock format must be 1");
  rejectUnknown(value, ["format", "dataset", "stages"], "corpus policy lock");
  const dataset = requiredString(value.dataset, "corpus policy lock dataset");
  if (dataset !== registry.dataset) throw new Error(`corpus policy lock dataset ${dataset} does not match ${registry.dataset}`);
  if (!isRecord(value.stages)) throw new Error("corpus policy lock stages must be an object");
  rejectUnknown(value.stages, ["compile", "localConformance"], "corpus policy lock stages");
  return {
    format: 1,
    dataset,
    stages: {
      compile: parseStage(value.stages.compile, "corpus policy lock compile"),
      localConformance: parseStage(value.stages.localConformance, "corpus policy lock localConformance"),
    },
  };
}

export function loadCorpusPolicyLock(
  registry: CorpusRegistry,
  policyPath: string,
): { lock: CorpusPolicyLock; text: string; sha256: string } {
  const text = readRegularFileWithin(registry.root, policyPath, "corpus policy lock").toString("utf8");
  return { lock: parseCorpusPolicyLock(registry, text), text, sha256: sha256Bytes(text) };
}

export function formatCorpusPolicyLock(lock: CorpusPolicyLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export function freezeCorpusPolicy(registry: CorpusRegistry, policyPath: string): { path: string; sha256: string } {
  const text = formatCorpusPolicyLock(currentCorpusPolicyLock(registry));
  atomicWriteGenerated(registry.root, policyPath, text);
  return { path: policyPath, sha256: sha256Bytes(text) };
}
