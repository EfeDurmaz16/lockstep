import { legacyGoSdk } from "../legacy/go.js";
import type { SdkSwitch } from "./types.js";

export const SWITCH: SdkSwitch = { emitter: "legacy", legacy: legacyGoSdk };
