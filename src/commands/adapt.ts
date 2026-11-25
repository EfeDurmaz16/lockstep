import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { startReads } from "../adapt/targets.js";
import { invocationCwd, resolveUserPath } from "../project.js";
import { arg, positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";

/**
 * Everything adapt needs after its arguments are read: the mapper, the emitters, the installers and the spec
 * loader. Loaded inside run(), after the read of a --from-dir folder has been handed to the worker, so the
 * worker reads the SDK while this thread loads these modules and then the spec.
 */
async function rest() {
  const [legacy, command, restore, policy, shared, exit] = await Promise.all([import("../adapt.js"), import("../adapt/command.js"), import("../adapt/restore.js"), import("../exit-policy.js"), import("./shared.js"), import("./exit.js")]);
  return { ...legacy, ...command, ...restore, ...policy, ...shared, ...exit };
}

export async function run({ argv }: CommandContext): Promise<void> {
  // v2 with --from-dir: the folder is read from the first moment (the same read locate() would ask for later).
  const early = arg("--from-dir", argv);
  const reads = early && !argv.includes("--restore") && !arg("--exports", argv) && !arg("--import", argv) ? startReads(positionals(argv), arg("--language", argv), resolveUserPath(early, process.cwd(), invocationCwd())) : undefined;
  const { adaptDraft, defaultRegistryPath, formatAdapt, guessLanguage, mappedTarget, readAdaptSurface, refuseRemotePackage, upsertRegistry, runAdapt, runRestore, EXIT, judgeAdapt, loadOpenApi, missingSpec, projectOf, reportJudgment, specRef, userFile, userOut, exitAfterOutput } = await rest();
  if (argv.includes("--restore")) {
    const project = projectOf(argv);
    const result = runRestore({ configPath: project?.path ?? resolve(invocationCwd(), "lockstep.yaml") });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    return exitAfterOutput(result.exitCode);
  }
  const pkg = positionals(argv)[0];
  if (!pkg && !arg("--from-dir", argv)) usage();
  if (pkg) refuseRemotePackage(pkg);
  const project = projectOf(argv);
  const specPath = arg("--spec", argv) ? specRef(arg("--spec", argv)!) : project?.spec;
  if (!specPath) return missingSpec();
  const ir = loadOpenApi(specPath, {
    overlay: project?.overlay,
    graphqlName: arg("--spec", argv) ? undefined : project?.name,
  });
  // v2 maps by the routes the SDK sends. --exports has no source to read, so it keeps the
  // v1 name matcher, whose rows say so.
  if (!arg("--exports", argv)) {
    if (arg("--import", argv)) {
      process.stderr.write("--import is a v1 flag that only works with --exports. adapt imports the package's own entry; pass --ctor <Class> to choose the client class.\n");
      process.exit(2);
    }
    const fromDir = arg("--from-dir", argv);
    const outFlag = arg("--out", argv);
    const registryFlag = arg("--registry", argv);
    const result = await runAdapt({
      ir,
      positionals: positionals(argv),
      language: arg("--language", argv),
      ...(fromDir ? { fromDir: userFile(fromDir) } : {}),
      projectRoot: project ? dirname(project.path) : invocationCwd(),
      ...(project ? { configPath: project.path } : {}),
      ...(outFlag ? { out: userOut(outFlag) } : {}),
      ...(registryFlag ? { registry: userOut(registryFlag) } : {}),
      ...(arg("--sandbox", argv) ? { sandbox: userOut(arg("--sandbox", argv)!) } : {}),
      ...(arg("--class", argv) ? { className: arg("--class", argv)! } : {}),
      ...(arg("--ctor", argv) ? { exportName: arg("--ctor", argv)! } : {}),
      ...(arg("--pkg-version", argv) ? { versionFlag: arg("--pkg-version", argv)! } : {}),
      json: argv.includes("--json"),
      ...(reads ? { reads } : {}),
    });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    return exitAfterOutput(result.exitCode);
  }
  const language = guessLanguage(pkg!, arg("--language", argv));
  const className = arg("--class", argv) ?? `${ir.name.replace(/[^A-Za-z0-9]/g, "") || "Published"}Published`;
  const exportsPath = arg("--exports", argv);
  const fromDir = arg("--from-dir", argv);
  const surface = readAdaptSurface({
    pkg: pkg!,
    language,
    exportsFile: exportsPath ? userFile(exportsPath) : undefined,
    installDir: fromDir ? userFile(fromDir) : undefined,
    sandbox: arg("--sandbox", argv),
    importName: arg("--import", argv),
  });
  const result = adaptDraft({
    ir,
    pkg: pkg!,
    language,
    className,
    surface,
    importName: arg("--import", argv),
    ctor: arg("--ctor", argv),
    versionFlag: arg("--pkg-version", argv),
  });
  const out = userOut(arg("--out", argv) ?? (language === "py" ? "adapters/python.py" : "adapters/typescript.ts"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, result.source);
  const judgment = judgeAdapt({
    pkg: pkg!,
    language,
    languageExplicit: Boolean(arg("--language", argv)),
    mapped: result.mappings.filter((row) => mappedTarget(row)).length,
    total: result.mappings.length,
  });
  // Zero mapped is no evidence. Recording it would make trust and audit report a 0% client.
  const registryFlag = arg("--registry", argv);
  if (judgment.exit !== EXIT.cannotJudge) upsertRegistry(registryFlag ? userOut(registryFlag) : defaultRegistryPath(), result.entry);
  process.stdout.write(formatAdapt(pkg!, result.mappings, out));
  if (!result.version) {
    process.stderr.write(
      `${pkg!}: could not read the installed version, so the mapping is stored unversioned. audit reports an unversioned mapping as unavailable. Pass --pkg-version <exact> to record it.\n`,
    );
  }
  process.exitCode = reportJudgment(judgment);
}
