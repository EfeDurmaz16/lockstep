import type { OperationKind } from "../../ir.js";

/** Read verbs that say nothing about cardinality. On a collection route the surface says `list`. */
export const GENERIC_READ_VERBS: ReadonlySet<string> = new Set(["get", "fetch", "retrieve", "read", "show", "find"]);

/** What each plain CRUD verb means, so `names.verbs` can respell an authored one. */
export const CRUD_VERBS: Readonly<Record<string, OperationKind>> = {
  list: "list",
  get: "get",
  retrieve: "get",
  fetch: "get",
  read: "get",
  show: "get",
  create: "create",
  update: "update",
  delete: "delete",
  remove: "delete",
  destroy: "delete",
};

/**
 * Verbs that are safe to read off a summary or a trailing path segment
 * without the author's operationId agreeing. Words that are just as often a
 * noun in an API (order, charge, claim, comment, label, draft, batch, export,
 * import, report, refund, transfer, search, share, reply, forward, request,
 * release, schedule, log, review, sign, flag, track, rate, vote, like, view)
 * stay out: they need the operationId to lead with them.
 */
export const STRONG_VERBS: ReadonlySet<string> = new Set([
  "accept", "activate", "add", "apply", "approve", "archive", "assign", "attach", "authenticate", "authorize",
  "ban", "block", "cancel", "capture", "clone", "close", "complete", "confirm", "connect", "copy", "deactivate",
  "decline", "detach", "disable", "disconnect", "dismiss", "duplicate", "enable", "execute", "expire", "finalize",
  "generate", "invite", "join", "leave", "lock", "login", "logout", "merge", "move", "mute", "pause", "pay",
  "preview", "publish", "reactivate", "redeem", "regenerate", "reject", "remove", "rename", "reopen", "replay",
  "resend", "reset", "resolve", "restart", "restore", "resume", "retry", "revoke", "rotate", "run", "send",
  "set", "start", "stop", "submit", "subscribe", "suspend", "sync", "terminate", "trigger", "unarchive",
  "unassign", "unban", "unblock", "unlock", "unmute", "unpublish", "unsubscribe", "upgrade", "validate",
  "verify", "void", "withdraw",
]);

/** Every word the engine accepts as the leading verb of an authored operationId. */
export const VERBS: ReadonlySet<string> = new Set([
  ...STRONG_VERBS,
  ...Object.keys(CRUD_VERBS),
  "abort", "ack", "acknowledge", "aggregate", "analyze", "append", "ask", "batch", "begin", "bind", "bulk",
  "calculate", "call", "change", "charge", "check", "claim", "clear", "commit", "compare", "compute", "configure",
  "consume", "convert", "count", "decrypt", "deploy", "describe", "detect", "dispatch", "download", "edit",
  "embed", "encrypt", "end", "enqueue", "enroll", "escalate", "estimate", "evaluate", "exchange", "exists",
  "export", "extend", "filter", "finish", "flag", "flush", "follow", "forward", "grant", "handle", "hide",
  "ignore", "import", "increment", "index", "ingest", "initialize", "initiate", "insert", "inspect", "install",
  "introspect", "invalidate", "invoke", "issue", "kill", "label", "launch", "link", "load", "lookup", "mark",
  "match", "migrate", "modify", "notify", "open", "order", "parse", "patch", "perform", "ping", "pin", "poll",
  "post", "predict", "prepare", "process", "promote", "provision", "purchase", "purge", "push", "put", "query",
  "queue", "rebuild", "receive", "recover", "redact", "refresh", "refund", "register", "reindex", "release",
  "reload", "render", "renew", "reorder", "replace", "reply", "report", "request", "reschedule", "reserve",
  "resize", "respond", "return", "reverse", "review", "rollback", "save", "scan", "schedule", "search", "seed",
  "select", "share", "show", "sign", "simulate", "skip", "snooze", "sort", "split", "star", "stream", "summarize",
  "swap", "switch", "tag", "test", "toggle", "track", "train", "transcribe", "transfer", "transform", "translate",
  "unfollow", "uninstall", "unlink", "unpin", "unregister", "unset", "unstar", "untag", "upload", "upsert",
  "use", "view", "vote", "wait", "watch", "write",
]);

/**
 * Verbs that open a verb-and-object path segment: `add_lines`,
 * `mark_uncollectible`, `create_force_capture`. Narrower than VERBS on
 * purpose: `test_clocks`, `report_runs` and `login_links` are things.
 */
export const PHRASE_VERBS: ReadonlySet<string> = new Set([
  "accept", "activate", "add", "apply", "approve", "attach", "cancel", "capture", "clear", "collect", "complete",
  "confirm", "create", "deactivate", "decline", "decrement", "detach", "expire", "finalize", "fund", "increment",
  "mark", "present", "process", "reject", "remove", "reopen", "resend", "restore", "revoke", "rotate", "send",
  "submit", "update", "validate", "verify", "void",
]);
