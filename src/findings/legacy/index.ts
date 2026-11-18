// Read-only adapters from the finding shapes commands print today to the kernel Finding.
// They import the old types with `import type` only and change no command. Each is deleted by
// the PR that makes its command emit Finding directly; bench/data/kernel-debt.json names it.
export { fromAuditJson } from "./audit.js";
export { fromCheckJson } from "./check.js";
export { fromFleetJson } from "./fleet.js";
export { fromDocsCheckJson } from "./docs-check.js";
export { fromImpactJson } from "./impact.js";
export { fromTrustJson } from "./trust.js";
export { fromVerifyJson } from "./verify.js";
