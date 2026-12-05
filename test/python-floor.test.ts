import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { DEFAULT_PYTHON_FLOOR, parsePythonFloor, pythonArgv, spawnPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";

const spec = readFileSync(resolve("test/fixtures/python-floor.yaml"), "utf8");
const ir = parseOpenApi("python-floor", spec);

function runUv(floor: string, code: string, dir: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, `_probe_${floor}.py`);
  writeFileSync(script, code);
  return new Promise((done, fail) => {
    const child = spawnPython([script], {
      floor,
      cwd: dir,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`python ${floor} timed out`));
    }, 60_000);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

/** Import the shipped package from src/ and evaluate the hints of every class its types package defines. */
const HINTS = `import importlib, sys, typing
sys.path.insert(0, "src")
pkg = importlib.import_module("floor_api")
types_pkg = importlib.import_module("floor_api.types")
names = [name for name in types_pkg.__all__]
classes = 0
for name in names:
    obj = getattr(types_pkg, name)
    if isinstance(obj, type) and getattr(obj, "__annotations__", None):
        typing.get_type_hints(obj)
        classes += 1
async_name = next(name for name in dir(pkg) if name.startswith("Async") and name.endswith("Client"))
print("ok", classes, types_pkg.BenefitType, async_name)
`;

/** The Python source of the kit's types package, joined. */
function typesSource(files: Record<string, string>): string {
  return Object.entries(files).filter(([path]) => /^src\/floor_api\/types\/.+\.py$/.test(path)).map(([, text]) => text).join("\n");
}

describe("python floor", () => {
  it("defaults to 3.9", () => {
    expect(parsePythonFloor().text).toBe(DEFAULT_PYTHON_FLOOR);
    expect(parsePythonFloor("3.9").minor).toBe(9);
    expect(parsePythonFloor("3.10").minor).toBe(10);
    expect(pythonArgv("3.10", false).args).toEqual(["run", "--no-project", "--python", "3.10", "python", "-I", "-S", "-B"]);
  });

  it("writes one typing style, Optional and Union, that the 3.9 floor reads (D12)", () => {
    const files = generateSurfaces(ir).files;
    const py = typesSource(files);
    expect(py).toContain("from typing import");
    expect(py).toContain("Optional[");
    expect(py).toMatch(/BenefitType: TypeAlias = Union\[BenefitCustomType, BenefitDiscordType\]/);
    // No PEP 604 union outside strings and comments: 3.9 cannot evaluate one.
    expect(py.split("\n").filter((line) => !/^\s*(#|"|')/.test(line) && /\w \| \w/.test(line))).toEqual([]);
    expect(files["pyproject.toml"]).toContain('requires-python = ">=3.9"');
  });

  it("keeps the same typing style on a 3.10 floor and raises only the floor (D12)", () => {
    const files = generateSurfaces(ir, { pythonFloor: "3.10" }).files;
    expect(typesSource(files)).toBe(typesSource(generateSurfaces(ir).files));
    expect(files["pyproject.toml"]).toContain('requires-python = ">=3.10"');
    expect(files["ci/lockstep.yml"]).toContain('python: ["3.10","3.14"]');
  });

  it("imports on 3.9 and 3.13 and evaluates every model and TypedDict hint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-pyfloor-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    for (const floor of ["3.9", "3.13"] as const) {
      const result = await runUv(floor, HINTS, dir);
      expect(result.status, `${floor} ${result.stderr}`).toBe(0);
      expect(result.stdout).toMatch(/^ok [1-9]\d* /);
    }
  }, 90_000);
});
