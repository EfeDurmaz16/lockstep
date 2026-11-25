import type { SdkSwitch } from "./types.js";

/** Python is native (design-pr6 6.4 F.1): the kit's Python SDK comes from src/emit/python. */
export const SWITCH: SdkSwitch = { emitter: "native" };
