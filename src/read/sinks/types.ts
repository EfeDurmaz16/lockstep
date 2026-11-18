// A sink row is a reviewed statement about one known function that sends a request ("axios.get
// sends GET to its first argument"). Rows are data in src/read/sinks/<language>.ts; the call graph
// binds a call to a row and the evaluator reads the verb, URL, query and body through it. Types only.
import type { LanguageId } from "../../lang.js";
import type { GeneratorId } from "../inputs.js";

export type ValueSource =
  /** positional index or keyword name */
  | { arg: number | string }
  /** getAPIList(path, Page, { method: 'post' }) */
  | { option: { arg: number | string; key: string; default?: string } }
  /** the callee's own name: { get: "GET", post: "POST" } */
  | { name: Record<string, string> }
  | { const: string }
  /** new Request(verb, url) then client.send(request) */
  | { receiverCtor: number };

export interface SinkRow {
  /** "ts/axios.request", "go/net-http.NewRequest", "ts/stainless.client" */
  id: string;
  language: LanguageId;
  /** Callee name, or receiver and method. `receiver` is a RegExp source tested against the receiver's last name or resolved class. */
  callee?: string;
  receiver?: string;
  method?: string;
  /** Import the file must have for the row to apply ("axios", "net/http"). Absent for SDK-runtime rows keyed by a generator. */
  requiresImport?: string;
  generator?: GeneratorId;
  verb: ValueSource;
  url: ValueSource;
  query?: ValueSource;
  body?: ValueSource;
  /** The only value; kept as a column so a later source of rows is visible. */
  provenance: "manual";
}
