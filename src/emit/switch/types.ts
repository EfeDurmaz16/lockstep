/**
 * One switch per language (design-pr6 4.5 and decision 0 risk 1): each SDK is
 * either legacy or native, never both in one kit. A lane flips its language by
 * writing `export const SWITCH: SdkSwitch = { emitter: "native" };` in its own
 * switch file and deleting src/emit/legacy/<lang>.ts, so three lanes never edit
 * one shared file. The switch files go in stage X.
 */
import type { LegacySdk } from "../legacy/shared.js";

export type SdkSwitch = { readonly emitter: "legacy"; readonly legacy: LegacySdk } | { readonly emitter: "native" };
