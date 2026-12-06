// The documented-endpoints view of a docs site, kept at this path for its callers (routes/fleet.ts,
// routes/command.ts, recover/*, read/reference.ts, org/probe.ts, commands/read.ts). The reader lives in
// src/docs/legacy/routes-view.ts. Design PR 9 section 5, step M6.
export type { DocumentedEndpoint, DocContext, DocsExtraction } from "../docs/legacy/routes-view.js";
export { extractDocs, extractDocsText, redactSecrets } from "../docs/legacy/routes-view.js";
