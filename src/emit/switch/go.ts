import type { SdkSwitch } from "./types.js";

/** Go is native (design-pr6 6.4 F.1): the kit's Go SDK comes from src/emit/go. */
export const SWITCH: SdkSwitch = { emitter: "native" };
