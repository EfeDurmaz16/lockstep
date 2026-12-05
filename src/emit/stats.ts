/**
 * The kit's stats stamp and api.md route lines (design-pr6 4.5). The stamp is
 * the Stainless-style `.lockstep.stats.yml` the readers of PR 2 and PR 4
 * already parse; api.md lists every method with its HTTP route. Pure.
 */
import type { ClientModel } from "../client/model.js";
import { canonicalJson } from "../corpus-registry.js";
import { escapeHtml } from "../html-escape.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { contentDigest } from "../source/document.js";
import { SDK_TARGETS, type SdkTarget } from "./contract.js";
import type { EmitResult } from "./pack.js";

export interface KitStats {
  configured_endpoints: number;
  spec_hash: string;
  config_hash: string;
  /**
   * The generator contract, not its version: the version string appears in a kit only inside artifact-manifest.json
   * (design-pr8 2.8), so a Lockstep upgrade that renders the same bytes changes no other file.
   */
  lockstep_contract: number;
  runtime_version: string;
  targets: Record<SdkTarget, { operations: number; omitted: number }>;
}
export const STATS_FILE = ".lockstep.stats.yml";

/** Lines of a rendered text (a final newline ends the last line, it does not start one). The one line count every pack's budget uses. */
export function lineCount(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1)) count += 1;
  return text.endsWith("\n") ? count - 1 : count;
}

/**
 * The digest of the configuration the kit was generated with: the kit's lockstep.yaml text when it has one (the
 * user's file, or the one this generate writes), so a second generate over the kit it wrote, and verify, hash the
 * same bytes. Without a project file, the client config with identity as resolved (the model's KitIdentity). The
 * default nesting is left out of that form: the product default decides it on the first run and the kit's lock on
 * the next, and the names it gives are pinned by lockstep.lock, which is part of the kit.
 */
function configHash(model: ClientModel, inputs: GenerationInputs, projectText: string | undefined): string {
  if (projectText !== undefined) return contentDigest(projectText);
  const { identity: _written, defaultNesting: _nesting, ...rest } = inputs.client;
  return contentDigest(canonicalJson({ ...rest, identity: model.identity }));
}

export function kitStats(model: ClientModel, inputs: GenerationInputs, results: readonly Pick<EmitResult, "stamp" | "stats">[], projectText?: string): KitStats {
  const total = model.operations.size;
  const counted = new Map<SdkTarget, number>(results.map((result) => [result.stamp.target, result.stats.operations] as const));
  const targets = {} as Record<SdkTarget, { operations: number; omitted: number }>;
  for (const target of SDK_TARGETS) {
    const operations = counted.get(target) ?? [...model.operations.values()].filter((contract) => contract.names[target]).length;
    targets[target] = { operations, omitted: total - operations };
  }
  return {
    configured_endpoints: total,
    spec_hash: inputs.spec.digest,
    config_hash: configHash(model, inputs, projectText),
    lockstep_contract: inputs.generator.contract,
    runtime_version: inputs.runtimes.packs.ts.version,
    targets,
  };
}

const LANGUAGE_TITLES: Readonly<Record<SdkTarget, string>> = { ts: "TypeScript", python: "Python", go: "Go" };

function scalar(value: string | number): string {
  return typeof value === "number" ? String(value) : JSON.stringify(value);
}

/** Flat YAML, sorted keys, one nested level for targets. No dependency on the yaml package. */
export function formatStats(stats: KitStats): string {
  const lines: string[] = [];
  const keys = (Object.keys(stats) as (keyof KitStats)[]).sort();
  for (const name of keys) {
    if (name === "targets") {
      lines.push("targets:");
      for (const target of [...SDK_TARGETS].sort()) {
        lines.push(`  ${target}:`);
        lines.push(`    omitted: ${stats.targets[target].omitted}`);
        lines.push(`    operations: ${stats.targets[target].operations}`);
      }
      continue;
    }
    lines.push(`${name}: ${scalar(stats[name])}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * One line per method, in the Stainless form the api.md manifest reader parses (src/read/manifests/apimd.ts):
 * "- <code title="get /inboxes/{id}/threads">client.inboxes.threads.list(params) -&gt; Page[Thread]</code>".
 */
export function apiMdSection(target: SdkTarget, rows: readonly { call: string; returns: string; method: string; path: string; deprecated: boolean }[]): string {
  const lines = rows.map((row) => `- <code title="${escapeHtml(`${row.method.toLowerCase()} ${row.path}`)}">${escapeHtml(`${row.call} -> ${row.returns}`)}</code>${row.deprecated ? " (deprecated)" : ""}`);
  return `## ${LANGUAGE_TITLES[target]}\n\n${lines.join("\n")}\n`;
}
