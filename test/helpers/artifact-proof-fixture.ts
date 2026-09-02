import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ArtifactCommandRunner } from "../../src/artifact-proof.js";
import { ARTIFACT_NPM_VERSION } from "../../src/artifact-toolchain.js";
import type { ApiIR } from "../../src/ir.js";

/** A spec-free IR whose generated kit the proof can prove without registries. */
export const API: ApiIR = {
  name: "Proof Fixture",
  version: "1.2.3",
  baseUrl: "https://api.example.test",
  auth: "none",
  resources: [],
  schemas: {},
  source: { openapi: "3.1.0", pathCount: 0, operationCount: 0 },
  omitted: [],
};

/** Fakes npm pack, python -m build, archive inspection, and pyright so the
 *  proof materializes release bytes without touching a toolchain. */
export const materializationRunner: ArtifactCommandRunner = (command, args, options) => {
  const releaseAt = () => JSON.parse(readFileSync(join(options.cwd, "release-manifest.json"), "utf8")) as {
    version: string;
    npm: { name: string; files: string[] };
    python: { wheelFiles: string[]; sdistFiles: string[] };
  };
  if (command === "npm" && args[0] === "--version") {
    return { status: 0, stdout: `${ARTIFACT_NPM_VERSION}\n`, stderr: "" };
  }
  if (command === "npm" && args[0] === "pack") {
    const release = releaseAt();
    const destination = args[args.indexOf("--pack-destination") + 1]!;
    const filename = `proof-fixture-${release.version}.tgz`;
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, filename), `npm ${release.version}\n`);
    return {
      status: 0,
      stdout: JSON.stringify([{ filename, files: release.npm.files.map((path) => ({ path })) }]),
      stderr: "",
    };
  }
  if (command === "python3" && args[0] === "-m" && args[1] === "build") {
    const release = releaseAt();
    const destination = args[args.indexOf("--outdir") + 1]!;
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, `proof_fixture-${release.version}-py3-none-any.whl`), `wheel ${release.version}\n`);
    writeFileSync(join(destination, `proof_fixture-${release.version}.tar.gz`), `sdist ${release.version}\n`);
  }
  if (command === "python3" && args[0] === "-c") {
    const release = releaseAt();
    const archive = args[2] ?? "";
    const listing = archive.endsWith(".tgz")
      ? release.npm.files
      : archive.endsWith(".whl") ? release.python.wheelFiles : release.python.sdistFiles;
    return { status: 0, stdout: JSON.stringify(listing), stderr: "" };
  }
  if (command === process.execPath && args.includes("--verifytypes")) {
    return {
      status: 0,
      stdout: JSON.stringify({ summary: { errorCount: 0 }, typeCompleteness: { completenessScore: 1 } }),
      stderr: "",
    };
  }
  if (command === process.execPath && args.includes("--outputjson")) {
    return {
      status: 0,
      stdout: JSON.stringify({ summary: { filesAnalyzed: 1, errorCount: 0, warningCount: 0, informationCount: 0 } }),
      stderr: "",
    };
  }
  return { status: 0, stdout: "", stderr: "" };
};

