/**
 * The TypeScript pack, as a stub (design-pr6 S0.3): the emitter is not built,
 * and the vector host is the runtime's own program at a fixed path that lane
 * TS builds. Lane TS replaces this file with the real pack.
 */
import { join } from "node:path";
import { PROFILES } from "../../client/targets/registry.js";
import { PackNotBuilt, type LanguagePack } from "../pack.js";

/** The `runtime` subject host: speaks the wirekit worker protocol, bindings of kind "adapter". */
export const TS_VECTOR_HOST = "runtime/ts/test/vector-host.ts";

export const tsPack: LanguagePack = {
  id: "ts",
  profile: PROFILES.ts,
  writer: { language: "ts" },
  emit() {
    throw new PackNotBuilt("ts", "emit");
  },
  example() {
    throw new PackNotBuilt("ts", "example");
  },
  binding() {
    throw new PackNotBuilt("ts", "binding");
  },
  gates() {
    return [];
  },
  vectors: {
    targets: ["ts"],
    runtimeHost(packageRootDir: string, scratch: string) {
      return {
        command: process.execPath,
        args: ["--experimental-strip-types", join(packageRootDir, TS_VECTOR_HOST), "--scratch", scratch],
        cwd: scratch,
      };
    },
  },
};
