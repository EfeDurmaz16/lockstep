// Builds a DocsModel from the hand-written group fixtures of this folder: only the fields the run and live
// judges read are written in the JSON; the rest get neutral values here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OperationKey } from "../../../../../src/match/key.js";
import type { DocBlock, DocsModel, ExampleGroup, FenceContract, Hole, Lowered } from "../../../../../src/docs/types.js";
import type { LanguageId } from "../../../../../src/lang.js";

export interface BlockFixture {
  id: string;
  legacyId?: string;
  lang: string;
  language?: LanguageId;
  code: string;
  holes?: Hole[];
  lowered: Lowered[];
  hostClass?: DocBlock["hostClass"];
  check?: FenceContract["check"];
  session?: string;
}

export interface GroupFixture {
  id: string;
  operation?: OperationKey;
  page: string;
  canGate?: boolean;
  requests: BlockFixture[];
  responses: BlockFixture[];
}

export interface ModelFixture {
  apiHosts: string[];
  groups: GroupFixture[];
}

const CONTRACT: FenceContract = { check: "auto", unknownKeys: [], source: "default" };

export function blockOf(fixture: BlockFixture, page: string, ordinal = 0): DocBlock {
  const syntax: DocBlock["syntax"] = fixture.lang === "bash" ? "curl" : fixture.lang === "json" ? "json" : "code";
  return {
    id: fixture.id,
    legacyId: fixture.legacyId ?? `${page}:1`,
    anchor: { page, headingPath: [], ordinal, rendition: "local-file" },
    lang: fixture.lang,
    ...(fixture.language ? { language: fixture.language } : {}),
    syntax,
    code: fixture.code,
    kind: fixture.lowered.some((lowered) => lowered.kind === "response") ? "response-sample" : "api",
    hostClass: fixture.hostClass ?? "api",
    holes: fixture.holes ?? [],
    lowered: fixture.lowered,
    contract: { ...CONTRACT, check: fixture.check ?? "auto", ...(fixture.session ? { session: fixture.session } : {}) },
  };
}

export function modelOf(fixture: ModelFixture): DocsModel {
  const groups: ExampleGroup[] = fixture.groups.map((group) => ({
    id: group.id,
    ...(group.operation ? { operation: group.operation } : {}),
    binding: [{ by: "url", confidence: "high" }],
    requests: group.requests.map((block, index) => blockOf(block, group.page, index)),
    responses: group.responses.map((block, index) => blockOf(block, group.page, group.requests.length + index)),
    canGate: group.canGate ?? true,
  }));
  const blocks = groups.flatMap((group) => [...group.requests, ...group.responses]);
  return {
    schema: "lockstep.docs-model/v1",
    site: {
      schema: "lockstep.site/v1",
      origin: "file://docs",
      scope: "/",
      platform: "generic",
      fingerprint: [],
      robots: { fetched: false, disallowed: 0 },
      llms: { nested: [] },
      sitemaps: [],
      specs: [],
      pages: [...new Set(fixture.groups.map((group) => group.page))].map((url) => ({ url, kind: "reference-hand" as const, foundBy: ["local" as const] })),
      budget: { maxPages: 2000, maxBytes: 400 * 1024 * 1024, wallMs: 1_200_000, perHostConcurrency: 4, minIntervalMs: 0 },
      skipped: [],
      complete: true,
    },
    groups,
    blocks,
    params: [],
    endpoints: [],
    extraction: [],
    apiHosts: fixture.apiHosts,
    stats: { pages: 0, blocks: blocks.length, apiRelevant: blocks.length, lowered: blocks.length, outOfScopeLanguage: 0, ms: 0 },
  };
}

export function loadModel(name: string): DocsModel {
  return modelOf(JSON.parse(readFileSync(join(import.meta.dirname, name), "utf8")) as ModelFixture);
}
