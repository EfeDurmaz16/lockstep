/**
 * The Go pack, as a stub (design-pr6 S0.3): the emitter is not built, and the
 * vector host is the runtime's own program (`go run ./cmd/vectorhost` in
 * runtime/go) that lane GO builds. Lane GO replaces this file with the real pack.
 */
import { join } from "node:path";
import { PROFILES } from "../../client/targets/registry.js";
import { PackNotBuilt, type LanguagePack } from "../pack.js";

/** The `runtime` subject host package, relative to runtime/go. */
export const GO_VECTOR_HOST = "./cmd/vectorhost";

export const goPack: LanguagePack = {
  id: "go",
  profile: PROFILES.go,
  writer: { language: "go" },
  emit() {
    throw new PackNotBuilt("go", "emit");
  },
  example() {
    throw new PackNotBuilt("go", "example");
  },
  binding() {
    throw new PackNotBuilt("go", "binding");
  },
  gates() {
    return [];
  },
  vectors: {
    targets: ["go"],
    runtimeHost(packageRootDir: string, scratch: string) {
      return { command: "go", args: ["run", GO_VECTOR_HOST, "--scratch", scratch], cwd: join(packageRootDir, "runtime/go") };
    },
  },
};
