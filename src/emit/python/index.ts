/**
 * The Python pack, as a stub (design-pr6 S0.3): the emitter is not built, and
 * the vector host is the runtime's own program at a fixed path that lane PY
 * builds. One host serves both Python subjects: `--mode sync` or `--mode async`.
 * Lane PY replaces this file with the real pack.
 */
import { join } from "node:path";
import { PROFILES } from "../../client/targets/registry.js";
import { isolatedPythonEnv, pythonArgv } from "../../python-floor.js";
import { PackNotBuilt, type LanguagePack } from "../pack.js";

/** The `runtime` subject host: speaks the wirekit worker protocol, bindings of kind "adapter". */
export const PYTHON_VECTOR_HOST = "runtime/python/tests/vector_host.py";

export const pythonPack: LanguagePack = {
  id: "python",
  profile: PROFILES.python,
  writer: { language: "python" },
  emit() {
    throw new PackNotBuilt("python", "emit");
  },
  example() {
    throw new PackNotBuilt("python", "example");
  },
  binding() {
    throw new PackNotBuilt("python", "binding");
  },
  gates() {
    return [];
  },
  vectors: {
    targets: ["python", "python-async"],
    runtimeHost(packageRootDir: string, scratch: string, target?) {
      // The runtime package imports as `lockstep_runtime` from runtime/python, with httpx and pydantic beside it.
      const { command, args } = pythonArgv(undefined, true);
      return {
        command,
        args: [...args, join(packageRootDir, PYTHON_VECTOR_HOST), "--mode", target === "python-async" ? "async" : "sync", "--scratch", scratch],
        cwd: scratch,
        env: isolatedPythonEnv({ pythonPath: join(packageRootDir, "runtime/python") }),
      };
    },
  },
};
