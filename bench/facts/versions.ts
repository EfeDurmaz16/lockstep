// Fact package.version: one release version everywhere the kit states one (package.json, pyproject,
// the Go Version constant, release-manifest.json, the newest CHANGELOG entry, lockstep.yaml
// publish.version). Read as file text: these are the files a registry, a user and the release
// proof read.
// Fact release.bump: the documented release loop (an API version change, `bump --write`, then
// `generate`) leaves every one of those files at the version bump announced. Run on a scratch copy.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { Fact, FactReading, FactSource } from "../core/fact.js";
import { runProcess } from "../core/proc.js";

function read(root: string, file: string): string | undefined {
  const path = join(root, file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function reading(source: FactSource, value: string | undefined, missing: string, detail?: string): FactReading {
  return value ? { source, value, how: "file", ...(detail ? { detail } : {}) } : { source, unreadable: missing, how: "file" };
}

/** Every version the kit states, one reading per file. */
export function versionReadings(root: string): FactReading[] {
  const out: FactReading[] = [];
  const pkg = read(root, "package.json");
  out.push(reading("package.json", pkg ? (JSON.parse(pkg) as { version?: string }).version : undefined, "no package.json"));
  const pyproject = read(root, "pyproject.toml");
  out.push(reading("pyproject", pyproject ? /^version\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1] : undefined, "no pyproject.toml version"));
  const goDir = join(root, "go");
  let goVersion: string | undefined;
  if (existsSync(goDir)) {
    for (const name of readdirSync(goDir).filter((file) => file.endsWith(".go"))) {
      goVersion = /\bconst\s+Version\s*=\s*"([^"]+)"/.exec(readFileSync(join(goDir, name), "utf8"))?.[1];
      if (goVersion) break;
    }
  }
  out.push(reading("go.mod", goVersion, "no Go Version constant"));
  const release = read(root, "release-manifest.json");
  out.push({ ...reading("verify", release ? (JSON.parse(release) as { version?: string }).version : undefined, "no release-manifest.json"), detail: "release-manifest.json" });
  const changelog = read(root, "CHANGELOG.md");
  out.push(reading("changelog", changelog ? /^##\s*\[([^\]]+)\]/m.exec(changelog)?.[1] : undefined, "no CHANGELOG.md entry"));
  const project = read(root, "lockstep.yaml");
  let declared: string | undefined;
  if (project) {
    try {
      declared = ((parseYaml(project) as { publish?: { version?: unknown } } | null)?.publish?.version as string | undefined) ?? undefined;
    } catch {
      declared = undefined;
    }
  }
  out.push(reading("lockstep.yaml", declared ? String(declared) : undefined, "lockstep.yaml declares no publish.version"));
  return out;
}

export const packageVersion: Fact = {
  id: "package.version",
  describe: "package.json, pyproject, the Go Version constant, release-manifest.json, CHANGELOG and lockstep.yaml state one version",
  async read(ctx) {
    return versionReadings(ctx.subject.root);
  },
};

/** The spec file of a kit (the copy generate keeps beside the kit). */
function kitSpec(root: string): string | undefined {
  return ["openapi.yaml", "openapi.yml", "openapi.json"].find((name) => existsSync(join(root, name)));
}

export const releaseBump: Fact = {
  id: "release.bump",
  describe: "after an API version change, bump --write and generate, every version file states the version bump announced",
  async read(ctx) {
    const cli = ctx.subject.lockstepCli;
    if (!cli) return [{ source: "bump", unreadable: "no Lockstep build for this subject", how: "behavior" }];
    const specName = kitSpec(ctx.subject.root);
    if (!specName) return [{ source: "bump", unreadable: "the kit carries no OpenAPI spec copy", how: "behavior" }];
    mkdirSync(ctx.scratch, { recursive: true });
    const work = mkdtempSync(join(ctx.scratch, "release-"));
    const kit = join(work, "kit");
    cpSync(ctx.subject.root, kit, { recursive: true });
    const base = join(work, `base-${specName}`);
    cpSync(join(kit, specName), base);
    const text = readFileSync(join(kit, specName), "utf8");
    let doc: { info?: { version?: unknown } };
    try {
      doc = specName.endsWith(".json") ? (JSON.parse(text) as typeof doc) : (parseYaml(text) as typeof doc);
    } catch (error) {
      return [{ source: "bump", unreadable: `cannot parse the kit spec: ${error instanceof Error ? error.message : String(error)}`, how: "behavior" }];
    }
    doc.info = { ...(doc.info ?? {}), version: `${String(doc.info?.version ?? "0")}-next` };
    writeFileSync(join(kit, specName), specName.endsWith(".json") ? JSON.stringify(doc, null, 2) : stringifyYaml(doc));
    const env = { TMPDIR: work };
    const bump = await runProcess(process.execPath, [cli, "bump", "--base-spec", base, "--write"], { cwd: kit, env, timeoutMs: 120_000 });
    const announced = /BUMP\s+\S+\s+->\s+(\S+)/.exec(bump.stdout + bump.stderr)?.[1];
    if (bump.exit !== 0 || !announced) return [{ source: "bump", unreadable: `bump --write exited ${bump.exit}: ${(bump.stdout + bump.stderr).trim().split("\n").slice(-2).join(" ").slice(0, 200)}`, how: "behavior" }];
    const generate = await runProcess(process.execPath, [cli, "generate"], { cwd: kit, env, timeoutMs: 300_000 });
    if (generate.exit !== 0) return [{ source: "bump", value: announced, how: "behavior" }, { source: "verify", value: `generate exited ${generate.exit}`, how: "behavior" }];
    return [{ source: "bump", value: announced, how: "behavior", detail: "the version bump --write announced" }, ...versionReadings(kit)];
  },
};
