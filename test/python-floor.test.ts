import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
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

const HINTS = `import importlib.util, sys, typing
spec = importlib.util.spec_from_file_location("sdk", "sdk.py")
mod = importlib.util.module_from_spec(spec)
sys.modules["sdk"] = mod
spec.loader.exec_module(mod)
for name in dir(mod):
    if name.startswith("_"):
        continue
    obj = getattr(mod, name)
    if isinstance(obj, type) and getattr(obj, "__annotations__", None):
        typing.get_type_hints(obj)
async_name = next(name for name in dir(mod) if name.startswith("Async") and isinstance(getattr(mod, name), type))
assert mod.BenefitsListError is mod.BenefitsListError402, mod.BenefitsListError
print("ok", mod.BenefitType, async_name)
`;

describe("python floor", () => {
  it("defaults to 3.9", () => {
    expect(parsePythonFloor().text).toBe(DEFAULT_PYTHON_FLOOR);
    expect(parsePythonFloor("3.9").minor).toBe(9);
    expect(parsePythonFloor("3.10").minor).toBe(10);
    expect(pythonArgv("3.10", false).args).toEqual(["run", "--no-project", "--python", "3.10", "python", "-I", "-S", "-B"]);
  });

  it("emits Optional and Union on the 3.9 floor, and defines BenefitCustom first", () => {
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    expect(py).toContain("from typing import");
    expect(py).toContain("Optional[");
    expect(py).toContain("Union[");
    expect(py).toMatch(/BenefitType = Union\["BenefitCustomType", "BenefitDiscordType"\]/);
    expect(py).toContain("NodeListType = list[");
    expect(py.indexOf("class BenefitCustomType")).toBeLessThan(py.indexOf("BenefitType = Union["));
    expect(py.indexOf("class LLMMetadataType")).toBeLessThan(py.indexOf("\nEventPayloadType ="));
    expect(py).toMatch(/JsonValueType = Union\[.*list\["JsonValueType"\]/);
    expect(py).not.toMatch(/^[A-Za-z_][A-Za-z0-9_]* = .+\|./m);
    expect(generateSurfaces(ir).files["pyproject.toml"]).toContain('requires-python = ">=3.9"');
  });

  it("emits PEP 604 unions on a 3.10 floor", () => {
    const files = generateSurfaces(ir, { pythonFloor: "3.10" }).files;
    const py = files["sdk.py"] ?? "";
    expect(py).toContain('BenefitType = "BenefitCustomType" | "BenefitDiscordType"');
    expect(py).toContain("int | None");
    expect(files["pyproject.toml"]).toContain('requires-python = ">=3.10"');
    expect(files["ci/lockstep.yml"]).toContain('python: ["3.10","3.14"]');
  });

  it("imports on 3.9 and 3.13 and evaluates every TypedDict hint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-pyfloor-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    for (const floor of ["3.9", "3.13"] as const) {
      const result = await runUv(floor, HINTS, dir);
      expect(result.status, `${floor} ${result.stderr}`).toBe(0);
      expect(result.stdout).toMatch(/ok/);
    }
  }, 90_000);
});
