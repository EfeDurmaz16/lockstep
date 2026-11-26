// The data shape of a dialect pack: rules that read one generator's request idiom with regular
// expressions over the blocks of a file (functions, classes, top-level statements). A pack is a .ts
// data module, never YAML, and carries the pinned public repositories that prove each rule.
import type { LanguageId } from "../../lang.js";
import type { HttpVerb } from "../../match/route.js";
import type { GeneratorId } from "../inputs.js";

export interface Capture {
  /** RegExp source, flags "m". The first match inside the unit is used unless the rule is `multi`. */
  re: string;
  /**
   * Default 1. When the pattern has several groups and `group` is not set, the first group that took
   * part in the match is used, so alternatives (`a(x)|b(y)`) need no second capture. With transform
   * "join-args" and no `group`, every group that took part is one piece.
   */
  group?: number;
  /** Default "unit". "class" is the class block that holds the unit; "file" is the whole file. */
  scope?: "unit" | "file" | "class";
  /** Map of captured text to a value ("Get" to "GET", "list" to "GET"). Applied after `transform`. */
  map?: Readonly<Record<string, string>>;
  /** Used when the pattern does not match (verb default GET for a known runtime). */
  default?: string;
  transform?: "upper" | "printf-holes" | "brace-holes" | "colon-holes" | "dollar-holes" | "join-args" | "strip-quotes";
  /**
   * RegExp source and replacement pairs applied in order after `transform` and before `map`. For a path
   * the generator assembles from a constant and the capture: a namespace in front ("^" to "files/"),
   * a route version written as a suffix (":(\\d+)$" to "_v$1").
   */
  replace?: ReadonlyArray<readonly [string, string]>;
}

export interface DialectRule {
  id: string; // "speakeasy-ts-func"
  languages: LanguageId[];
  /** Path patterns relative to the source root, "/" separated, "*" and "**" only. */
  files: string[];
  /** RegExp sources (flags "m"): a unit where any of them matches is not read by this rule. The mirror of `require`. */
  exclude?: string[];
  unit: "function" | "class" | "statement" | "file";
  /** Patterns that must all match inside the unit for the rule to apply. */
  require: string[];
  verb: Capture | { const: HttpVerb };
  path: Capture;
  operationId?: Capture;
  /**
   * The method a request belongs to, with the unit's owner in front ("AddressesApi.create" from
   * `self.create_endpoint = _Endpoint(`). Default: the block's own name, with its owner ("Files.list").
   */
  impl?: Capture;
  /** Several requests per unit: verb, path, operationId and impl captures are paired by order of appearance. */
  multi?: boolean;
  /** Text removed from the front of the captured path ("a.client.cfg.BasePath + "). */
  stripPrefix?: string;
  /**
   * RegExp source (flags "m") of the call that sends the request. The fact's site is the line of its first
   * match in the unit (with `multi`, the match of the same order), so the site is where the request is sent,
   * not where its path is written, and it is the line another producer names when it could not read that
   * call. Default: the line of the path.
   */
  send?: string;
  /**
   * RegExp source (flags "m") whose first group names the function that builds the request, called from the
   * unit: `self._x_serialize(` in a method that then sends what the helper returns. Captures with scope
   * "unit" run in that function (the one with the same owner, else the first of that name in the file); the
   * fact stays the unit's (its impl and `send` site), and its via chain gains the helper. A unit whose helper
   * is not in the file reads nothing.
   */
  helper?: string;
}

export interface PackFixture {
  repo: string;
  sha: string;
  language: LanguageId;
  /** Requests the rule reads over the whole repository at the sha (measured, with the command in the stage report). */
  expectRequests: number;
  /** Recall against the repository's own answer key at the sha. */
  minAnswerKeyRecall: number;
}

export interface DialectPack {
  id: GeneratorId;
  /** Generator versions the fixtures cover; another version still runs and adds a note. */
  testedVersions: string[];
  rules: DialectRule[];
  /** At least one pinned public repository per language the pack claims. */
  fixtures: PackFixture[];
}
