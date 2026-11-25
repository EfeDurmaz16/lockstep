import { legacyPythonSdk } from "../legacy/python.js";
import type { SdkSwitch } from "./types.js";

export const SWITCH: SdkSwitch = { emitter: "legacy", legacy: legacyPythonSdk };
