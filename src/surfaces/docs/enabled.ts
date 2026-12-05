/**
 * Which renderer writes the docs surface of every kit (design-pr7 4.10 and 7.1). One stage owns this file and flips
 * it once, in a commit of its own, so a red switch is reverted by one line. `generate --renderer docs=<kind>`
 * (hidden, until stage x1-switch-cut) overrides it for one run.
 */
export const RENDERER: "legacy" | "contract" = "contract";
