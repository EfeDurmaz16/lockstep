/**
 * The Python package metadata (design-pr6 4.7 emitPackage, cut C8):
 * pyproject.toml with pinned build requirements, the runtime dependencies the
 * vendored runtime imports (httpx, pydantic, typing-extensions; decision 0.9
 * adds none), pyright strict over the package, and pytest over the emitted
 * tests with `src` on the path.
 */
import type { KitFile } from "../../kit/generate.js";
import { parsePythonFloor } from "../../python-floor.js";
import type { EmitContext } from "../pack.js";
import { PY_SRC, PY_TESTS, type PyLayout } from "./layout.js";

/** Pinned so a build is the same on every machine (cut C8). */
export const PY_BUILD_REQUIRES = ["hatchling==1.27.0"] as const;
export const PY_DEPENDENCIES = ["httpx>=0.27.0", "pydantic>=2.11,<2.14", "typing-extensions>=4.10"] as const;
/** The pyright Lockstep itself pins (package.json) and the pytest the runtime is tested with. */
export const PY_DEV = ["pyright==1.1.411", "pytest==8.3.5"] as const;

/** The sdist members besides PKG-INFO, the same list release-manifest.json's sdistFiles is computed from. */
// The docs of every surface ship in the sdist too (design-pr7 D9): the reference pages, CLI.md, MCP.md, api.md,
// llms.txt and the tested examples they include, anchored to the kit root. src/release-artifacts.ts sdistFiles lists the same paths.
const SDIST_INCLUDE = (packageRoot: string): string[] => [
  `${packageRoot}/**`, "README.md", "CHANGELOG.md", "pyproject.toml", "quickstart.py", "quickstart_async.py",
  "tests/smoke.py", "tests/typecheck.py", "artifact-manifest.json", "release-manifest.json", "/surface-manifest.v2.json",
  "/CLI.md", "/MCP.md", "/api.md", "/llms.txt", "/reference/**", "/examples/**",
];

function toml(value: string): string {
  return JSON.stringify(value);
}

function list(values: readonly string[]): string {
  return `[${values.map(toml).join(", ")}]`;
}

export function emitPackage(ctx: EmitContext, layout: PyLayout): KitFile[] {
  const identity = ctx.model.identity;
  // Only a declared license and repository, as package.json: the publish proof reads both manifests back.
  const publish = ctx.inputs.client.identity.publish;
  const floor = parsePythonFloor(ctx.inputs.options.pythonFloor);
  const top = layout.pkg.includes("/") ? layout.pkg.slice(0, layout.pkg.indexOf("/")) : layout.pkg;
  const description = ctx.graph.api.description?.trim() ? firstSentence(ctx.graph.api.description) : `Python SDK for ${identity.product}.`;
  const classifiers = ["Intended Audience :: Developers", "Operating System :: OS Independent", "Programming Language :: Python :: 3",
    "Topic :: Software Development :: Libraries :: Python Modules", "Typing :: Typed"];
  const text = [
    "[build-system]",
    `requires = ${list(PY_BUILD_REQUIRES)}`,
    `build-backend = "hatchling.build"`,
    "",
    "[project]",
    `name = ${toml(identity.packages.pypi)}`,
    `version = ${toml(identity.version)}`,
    `description = ${toml(description)}`,
    `readme = "README.md"`,
    `requires-python = ">=${floor.text}"`,
    ...(publish?.license ? [`license = ${toml(publish.license)}`] : []),
    `classifiers = [\n${classifiers.map((row) => `  ${toml(row)},`).join("\n")}\n]`,
    `dependencies = [\n${PY_DEPENDENCIES.map((row) => `  ${toml(row)},`).join("\n")}\n]`,
    ...(publish?.repository ? ["", "[project.urls]", `Repository = ${toml(publish.repository)}`] : []),
    "",
    "[dependency-groups]",
    `dev = ${list(PY_DEV)}`,
    "",
    "# pyright strict over the whole package, the vendored runtime included. Package modules share",
    "# underscore helpers (self._client, the _runtime package), so private usage across them is allowed.",
    "[tool.pyright]",
    `include = [${toml(`${PY_SRC}/${layout.pkg}`)}]`,
    `typeCheckingMode = "strict"`,
    `pythonVersion = ${toml(floor.text)}`,
    "reportPrivateUsage = false",
    "reportImportCycles = false",
    "",
    "[tool.pytest.ini_options]",
    `pythonpath = [${toml(PY_SRC)}]`,
    `testpaths = [${toml(PY_TESTS)}]`,
    "",
    "[tool.hatch.build]",
    "reproducible = true",
    "",
    "[tool.hatch.build.targets.wheel]",
    `packages = [${toml(`${PY_SRC}/${top}`)}]`,
    "",
    "# The sdist holds the package and the files the release manifest lists (src/release-artifacts.ts), nothing else of the kit.",
    "[tool.hatch.build.targets.sdist]",
    `include = [\n${SDIST_INCLUDE(`${PY_SRC}/${top}`).map((row) => `  ${toml(row)},`).join("\n")}\n]`,
    "# go/ is the Go module; its README.md matches the unanchored include above.",
    `exclude = ["/go"]`,
    "",
  ].join("\n");
  return [{ path: "pyproject.toml", text: () => text }];
}

function firstSentence(text: string): string {
  const trimmed = text.trim();
  let end = -1;
  for (let index = 0; index < trimmed.length; index += 1) {
    const ch = trimmed[index]!;
    if (ch === "\n" || (ch === "." && (trimmed[index + 1] === " " || trimmed[index + 1] === "\n"))) {
      end = index;
      break;
    }
  }
  const line = end < 0 ? trimmed : trimmed.slice(0, end + 1).trim();
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}
