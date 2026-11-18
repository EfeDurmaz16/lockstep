// The corpus commands CI and scripts/corpus-run.mjs call: one module, one table row each.
import { aggregateCorpusEvidence, formatCorpusAggregate, type CorpusAggregateKind } from "../corpus-aggregate.js";
import { checkCorpusManifest, formatCorpusCheck } from "../corpus-check.js";
import { compileCorpusManifest, formatCorpusCompile } from "../corpus-compile.js";
import { corpusCheckEvidence, corpusCompileEvidence, corpusEvidenceExitCode } from "../corpus-evidence.js";
import { fetchCorpus, formatCorpusFetch } from "../corpus-fetch.js";
import { freezeCorpusPolicy } from "../corpus-policy.js";
import { loadCorpusRegistry } from "../corpus-registry.js";
import { parseCorpusShard } from "../corpus-shard.js";
import { formatApisGuruCensus, runApisGuruCensus } from "../apis-guru-census.js";
import { positiveNumberFlag, strictFlagValue, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { stats } from "./shared.js";

async function corpusStats(manifestPath: string): Promise<void> {
  const registry = loadCorpusRegistry(manifestPath);
  process.stdout.write(`dataset ${registry.dataset}: ${registry.unique} unique documents, ${registry.aliasCount} aliases\n`);
  for (const spec of registry.specs) {
    try {
      process.stdout.write(`# ${spec.name}\n`);
      stats(spec.file);
    } catch (error) {
      process.stdout.write(`${spec.name}: ${error instanceof Error ? error.message : error}\n`);
    }
  }
}

export async function run({ command, argv }: CommandContext): Promise<void> {
  if (!argv[0]) usage();
  const manifest = argv[0];
  if (command === "corpus-stats") return corpusStats(manifest);
  if (command === "corpus-apis-guru") {
    if (argv.includes("--accept-removals") && !argv.includes("--update-lock")) {
      process.stderr.write("--accept-removals requires --update-lock\n");
      process.exit(2);
    }
    const report = await runApisGuruCensus(manifest, {
      updateLock: argv.includes("--update-lock"),
      acceptRemovals: argv.includes("--accept-removals"),
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatApisGuruCensus(report));
    return;
  }
  if (command === "corpus-fetch") {
    const report = await fetchCorpus(manifest, {
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      updateLock: argv.includes("--update-lock"),
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatCorpusFetch(report));
    process.exitCode = report.ok ? 0 : 1;
    return;
  }
  if (command === "corpus-policy-freeze") {
    const registry = loadCorpusRegistry(manifest);
    const frozen = freezeCorpusPolicy(registry, strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json");
    process.stdout.write(`${JSON.stringify(frozen)}\n`);
    return;
  }
  if (command === "corpus-compile") {
    const shardRaw = strictFlagValue("--shard", argv);
    const report = compileCorpusManifest(manifest, {
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      policyPath: strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json",
      shard: shardRaw ? parseCorpusShard(shardRaw) : undefined,
    });
    const evidence = corpusCompileEvidence(report);
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(evidence, null, 2)}\n` : formatCorpusCompile(report));
    process.exitCode = corpusEvidenceExitCode(evidence);
    return;
  }
  if (command === "corpus-check") {
    const jobsRaw = strictFlagValue("--jobs", argv);
    const timeoutRaw = strictFlagValue("--timeout", argv);
    const timeoutSeconds = positiveNumberFlag("--timeout", timeoutRaw);
    const only = strictFlagValue("--only", argv);
    const shardRaw = strictFlagValue("--shard", argv);
    if (only && shardRaw) {
      process.stderr.write("corpus-check cannot combine --only with --shard\n");
      process.exit(2);
    }
    const report = await checkCorpusManifest(manifest, {
      jobs: positiveNumberFlag("--jobs", jobsRaw, true),
      timeoutMs: timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000,
      only,
      shard: shardRaw ? parseCorpusShard(shardRaw) : undefined,
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      policyPath: strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json",
    });
    const evidence = corpusCheckEvidence(report);
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(evidence, null, 2)}\n` : formatCorpusCheck(report));
    process.exitCode = corpusEvidenceExitCode(evidence);
    return;
  }
  if (command === "corpus-aggregate") {
    const kindRaw = strictFlagValue("--kind", argv);
    if (kindRaw !== "compile" && kindRaw !== "check") {
      process.stderr.write("--kind must be compile or check\n");
      process.exit(2);
    }
    const inputDir = strictFlagValue("--input-dir", argv);
    if (!inputDir) {
      process.stderr.write("--input-dir requires a value\n");
      process.exit(2);
    }
    const evidence = aggregateCorpusEvidence(manifest, {
      kind: kindRaw as CorpusAggregateKind,
      inputDir,
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      policyPath: strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json",
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(evidence, null, 2)}\n` : formatCorpusAggregate(evidence));
    // Same pipe as corpus-compile and corpus-check: the launcher reads this
    // verdict through spawnSync, and process.exit() would truncate an aggregate
    // larger than the 64 KiB pipe buffer into a missing verdict.
    process.exitCode = corpusEvidenceExitCode(evidence);
    return;
  }
  throw new Error(`corpus module has no command ${command}`);
}
