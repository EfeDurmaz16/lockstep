// Stone (Dropbox): every route is an RPC-style POST to /2/<namespace>/<route>. The transports write the
// /2 in front of every route (dropbox-sdk-js src/utils.js:10, dropbox-sdk-python dropbox_client.py:141
// and 816, dropbox-sdk-go-unofficial v6/dropbox/sdk.go:39 and 390), so the rules add it to the path.
// JavaScript: routes.x = function (arg) { return this.request('files/list_folder', ...) }. Go:
// dropbox.Request{ Namespace: "files", Route: "list_folder", ... }. Python: one module per namespace
// holding x = bb.Route("list_folder", 1, ...); a route of version 2 or more is sent as name_v2, and
// the namespace is the module name, so the Python rules are one per namespace module.
import type { DialectPack, DialectRule } from "./types.js";

export const stoneJs: DialectRule = {
  id: "stone-js-routes",
  languages: ["js"],
  files: ["**/routes.js"],
  unit: "function",
  require: ["\\bthis\\.request\\(\\s*['\"]"],
  verb: { const: "POST" },
  path: { re: "\\bthis\\.request\\(\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes", replace: [["^/?", "2/"]] },
};

export const stoneGo: DialectRule = {
  id: "stone-go-request",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["\\bdropbox\\.Request\\{"],
  verb: { const: "POST" },
  path: { re: "\\bNamespace:\\s*\"(\\w+)\",\\s*\\n\\s*Route:\\s*\"([^\"]+)\"", transform: "join-args", replace: [["^/?", "2/"]] },
};

/** Dropbox's Stone namespaces that hold routes (dropbox-sdk-python at f2fa594). */
export const STONE_NAMESPACES: readonly string[] = [
  "account", "auth", "check", "contacts", "file_properties", "file_requests", "files", "openid", "paper", "riviera", "sharing", "team", "team_log", "users",
];

export const stonePython: DialectRule[] = STONE_NAMESPACES.map((namespace) => ({
  id: `stone-python-${namespace}`,
  languages: ["python"],
  files: [`dropbox/${namespace}.py`, `**/dropbox/${namespace}.py`],
  unit: "statement",
  require: ["=\\s*bb\\.Route\\("],
  verb: { const: "POST" },
  path: {
    re: "\\bbb\\.Route\\(\\s*\"([^\"]+)\"\\s*,\\s*(\\d+)",
    transform: "join-args",
    replace: [
      ["/1$", ""],
      ["/(\\d+)$", "_v$1"],
      ["^", `2/${namespace}/`],
    ],
  },
}));

export const stone: DialectPack = {
  id: "stone",
  // The SDKs carry no Stone version.
  testedVersions: [],
  rules: [stoneJs, stoneGo, ...stonePython],
  fixtures: [
    { repo: "dropbox/dropbox-sdk-js", sha: "a4e59c12eb2c26fd0d2bf5675307a56d39ef7744", language: "js", expectRequests: 284, minAnswerKeyRecall: 1 },
    { repo: "dropbox/dropbox-sdk-python", sha: "f2fa594ba54d14ec09238208eee7914c43271f1e", language: "python", expectRequests: 284, minAnswerKeyRecall: 1 },
    { repo: "dropbox/dropbox-sdk-go-unofficial", sha: "ab7ecfd267ff46f7d1c011f2494d42cd8d444b60", language: "go", expectRequests: 284, minAnswerKeyRecall: 1 },
  ],
};
