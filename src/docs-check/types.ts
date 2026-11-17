/**
 * Shapes for `lockstep docs-check`. A docs page becomes code blocks and
 * parameter docs; each block becomes zero or more calls (HTTP, SDK, CLI); each
 * call is checked against the spec, an SDK source, or a CLI source; every
 * mismatch is a Finding anchored to a docs file and line.
 */

export type DocFormat = "markdown" | "mdx" | "html";

/** One docs page as read from disk or the network. `file` is a relative path or a URL. */
export interface DocPage {
  file: string;
  text: string;
  format: DocFormat;
}

/** What a code block is, decided from its info string and its body. */
export type ExampleLanguage =
  | "curl"
  | "http"
  | "typescript"
  | "javascript"
  | "python"
  | "cli"
  | "json"
  | "other";

/** Where a block sits: a request sample, a response sample, or neither. */
export type BlockRole = "request" | "response" | "plain";

export interface EndpointRef {
  method: string;
  path: string;
  file: string;
  line: number;
  source: "frontmatter" | "heading" | "prose";
}

export interface CodeBlock {
  /** Stable id: `file:line`. */
  id: string;
  file: string;
  /** 1-based line of the first code line in the docs file. */
  line: number;
  /** Raw fence language token, lowercased (`bash`, `ts`, `python`). */
  lang: string;
  /** Title from the info string (`cURL`, `Node.js`), when present. */
  title?: string;
  language: ExampleLanguage;
  role: BlockRole;
  code: string;
  /** Status code named in a response title (`200`, `422`), when present. */
  status?: number;
}

export type ParamLocation = "path" | "query" | "header" | "body" | "response";

/** A parameter row a docs page documents: a table row, a Mintlify field, or a bold-name line. */
export interface ParamDoc {
  file: string;
  line: number;
  name: string;
  location?: ParamLocation;
  /** True or false only when the docs state it; undefined when silent. */
  required?: boolean;
  type?: string;
  /** Inside an expandable or a nested properties list: compare anywhere in the schema. */
  nested: boolean;
  style: "table" | "component" | "bold" | "list";
  /** The endpoint of the nearest heading or the page frontmatter, if any. */
  endpoint?: EndpointRef;
  /** First line of the row's prose, used to spot SDK-only fields. */
  description?: string;
}

export interface ExtractedPage {
  page: DocPage;
  blocks: CodeBlock[];
  params: ParamDoc[];
  /** Endpoints the page names in frontmatter, headings, or prose. */
  endpoints: EndpointRef[];
  /** The endpoint frontmatter declares for the whole page, if any. */
  pageEndpoint?: EndpointRef;
}

export type FindingKind =
  | "unknown-endpoint"
  | "wrong-method"
  | "unknown-param"
  | "missing-required"
  | "unknown-field"
  | "invalid-enum"
  | "invalid-type"
  | "unknown-response-field"
  | "required-mismatch"
  | "unknown-sdk-method"
  | "unknown-sdk-argument"
  | "missing-sdk-argument"
  | "invalid-sdk-value"
  | "unknown-cli-command"
  | "unknown-cli-flag"
  | "execution-rejected";

export type Severity = "error" | "warning";

/** A text replacement inside one example's code, by character offset. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface Finding {
  kind: FindingKind;
  severity: Severity;
  file: string;
  /** Absolute 1-based line in the docs file. */
  line: number;
  language: ExampleLanguage | "prose";
  /** `POST /emails` when the finding is tied to one spec operation. */
  operation?: string;
  message: string;
  found?: string;
  expected?: string;
  /** Edits that repair this finding in the example code. Not serialized. */
  edits?: TextEdit[];
  /** The block this finding came from; absent for prose findings. */
  blockId?: string;
}

export type ExampleStatus = "ok" | "drift" | "skipped";

export interface ExecutionResult {
  target: "reference" | "live";
  method: string;
  url: string;
  status?: number;
  note: string;
}

export interface ExampleResult {
  id: string;
  file: string;
  line: number;
  language: ExampleLanguage;
  title?: string;
  status: ExampleStatus;
  /** Why the example was not checked. Set when status is skipped. */
  reason?: string;
  /** Operations the example resolved to. */
  operations: string[];
  /** What it was checked against: spec, sdk:<name>, cli:<name>. */
  checkedAgainst: string[];
  code: string;
  /** The example with every repairable finding applied. */
  corrected?: string;
  findings: Finding[];
  executions: ExecutionResult[];
}

export interface CrawlStats {
  start: string;
  index?: string;
  fetched: number;
  skippedByRobots: number;
  failed: { url: string; reason: string }[];
  limitHit: boolean;
}

export interface DocsCheckCounts {
  pages: number;
  examples: number;
  checked: number;
  ok: number;
  drift: number;
  skipped: number;
  paramDocs: number;
  findings: number;
  errors: number;
  warnings: number;
}

export interface DocsCheckReport {
  version: 1;
  source: string;
  spec?: string;
  sdks: string[];
  cli?: string;
  counts: DocsCheckCounts;
  examples: ExampleResult[];
  /** Findings from parameter docs and endpoint mentions outside code blocks. */
  prose: Finding[];
  crawl?: CrawlStats;
  /**
   * Set when most curl and HTTP examples call one host no spec server names (or the
   * spec names none): those examples were skipped, and `--host` would check them.
   */
  unmatchedHost?: { host: string; skipped: number; requests: number };
  notes: string[];
}

export type OutputFormat = "text" | "json" | "markdown" | "github";
