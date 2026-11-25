import { legacyTsSdk } from "../legacy/ts.js";
import type { SdkSwitch } from "./types.js";

export const SWITCH: SdkSwitch = { emitter: "legacy", legacy: legacyTsSdk };
