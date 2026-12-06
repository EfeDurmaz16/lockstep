/**
 * The kit CLI (design-pr7 4.6, 5.6): argv to a command, the command to invoke(), the result to stdout and the exit
 * code. Every network call goes through the core's invoke(), which validates, asks gate() for consent, checks the
 * credential and only then reaches the SDK bridge; this file passes the bridge along and never calls it. The
 * credential comes from --token-stdin, the environment or the profile file, never from a flag value.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configDirOf, readProfiles, type ResolvedTarget } from "../core/credentials.js";
import { createDeadline, type Deadline } from "../core/deadline.js";
import { makeFailure } from "../core/errors.js";
import { invoke, type InvokeContext } from "../core/invoke.js";
import type { CommandResult, Failure, PlannedRequest, Warning } from "../core/result.js";
import type { InputRow, OperationRow } from "../core/row.js";
import type { ApprovalRequest } from "../core/safety.js";
import { shownUrl, untrusted } from "../core/sanitize.js";
import { bytesSummary, isPlainObject } from "../core/shapes.js";
import { typesOf, type RawArgs } from "../core/validate.js";
import { driftWarning, PROCESS_WARNINGS, warningsFor } from "../core/warnings.js";
import { detectAgent, schemaCommand, searchCommands } from "./agent.js";
import { authStatus, forgetCredential, readHidden, storeCredential } from "./auth.js";
import { completeWords, completionScript, SHELLS, type Shell } from "./complete.js";
import { canPrompt, confirmRequest } from "./confirm.js";
import { resolveContext, setContext } from "./context.js";
import { builtinHelp, commandTree, environmentHelp, environmentRows, EXIT, EXIT_CODES, exitCodesHelp, GLOBAL_FLAGS, globalFlagsHelp, groupHelp, leafHelp, rootHelp } from "./help.js";
import { emptyGlobals, globalTakesValue, isGlobalFlag, parseGlobals, parseLeaf, type GlobalFlags } from "./parse.js";
import { commandLine, jsonText, listItems, outputMode, pickFields, renderResult, renderWarning, unmatchedFields } from "./render.js";
import { consentOf, DEFAULT_TIMEOUT_MS, err, fail, failureOf, jsonMode, out, profileNameOf, projectOf, readStdinText, targetOf, unknownCommand, withUserAgent, type CliDeps, type CliIo, type Session } from "./session.js";
import { trapSignals } from "./signals.js";
import { closest, commandsFromTable, nodeAt, resolveCommand, treeOf, type GroupNode } from "./tree.js";

export type { CliDeps, CliIo } from "./session.js";

/** The commands of the CLI itself. A root group of the same name (a kit that keeps pinned names) wins over it. */
const BUILTINS = ["help", "auth", "completion", "context", "schema", "search", "version", "__complete"] as const;
/* ------------------------------------------------------------------------
 * The CLI's own commands
 * --------------------------------------------------------------------- */

async function helpFor(s: Session, words: readonly string[], globals: GlobalFlags): Promise<number> {
  if (!words.length) {
    if (globals.json) {
      const tree = await commandTree(s.identity, s.deps.table, { types: (row) => typesOf(s.deps.table, row), examples: (op) => s.commands.examples(op) });
      out(s, `${jsonText({ ...tree, env: environmentRows(s.identity, s.deps.table.context) }, s.stdoutIsTty ? 2 : undefined)}\n`);
      return EXIT.ok;
    }
    out(s, rootHelp(s.identity, s.root) + (globals.all ? `\n${globalFlagsHelp()}\n${exitCodesHelp()}\n${environmentHelp(s.identity, s.deps.table.context)}` : ""));
    return EXIT.ok;
  }
  if (words.length === 1 && (words[0] === "exit-codes" || words[0] === "exit")) {
    out(s, globals.json ? `${jsonText(EXIT_CODES, 2)}\n` : exitCodesHelp());
    return EXIT.ok;
  }
  if (words.length === 1 && (words[0] === "flags" || words[0] === "global-flags")) {
    out(s, globals.json ? `${jsonText(GLOBAL_FLAGS, 2)}\n` : globalFlagsHelp());
    return EXIT.ok;
  }
  if (words.length === 1 && (words[0] === "environment" || words[0] === "env")) {
    out(s, globals.json ? `${jsonText(environmentRows(s.identity, s.deps.table.context), 2)}\n` : environmentHelp(s.identity, s.deps.table.context));
    return EXIT.ok;
  }
  const resolved = await resolveCommand(s.root, words, s.commands, { takesValue: globalTakesValue, isGlobal: isGlobalFlag });
  if (resolved.kind === "group") {
    out(s, await groupHelp(s.identity, resolved.node, s.deps.table, { all: globals.all }));
    return EXIT.ok;
  }
  if (resolved.kind === "unknown") {
    // `help auth`: a builtin's page, unless an API group of the same name took the word.
    const page = words.length === 1 ? builtinHelp(s.identity, words[0]!) : undefined;
    if (page !== undefined) {
      out(s, page);
      return EXIT.ok;
    }
    return fail(s, unknownCommand(s, resolved.at, resolved.word, resolved.suggestions), globals);
  }
  const row = await s.deps.table.operation(resolved.op);
  if (!row) return fail(s, makeFailure("internal", `the kit table has no operation ${resolved.op}`), globals);
  const types = await typesOf(s.deps.table, row);
  out(s, globals.json ? `${jsonText(schemaCommand(s.bin, row, types), 2)}\n` : leafHelp(s.identity, row, types, { all: globals.all, examples: await s.commands.examples(row.key) }));
  return EXIT.ok;
}

async function authCommand(s: Session, words: readonly string[], globals: GlobalFlags): Promise<number> {
  const sub = words[0];
  const configDir = configDirOf(s.identity, s.io.env);
  const profile = profileNameOf(s, globals);
  try {
    if (sub === "login") {
      const target = await targetOf(s, { ...globals, tokenStdin: false }, { noProfile: true });
      let credential: string;
      if (globals.tokenStdin || !s.io.stdin.isTTY) credential = readStdinText(s).split(/\r?\n/)[0] ?? "";
      else if (!canPrompt({ stdin: s.io.stdin, stderr: s.io.stderr, stdoutIsTty: s.stdoutIsTty }, { ...(s.agent !== undefined ? { agent: s.agent } : {}), noInput: globals.noInput })) {
        return fail(s, makeFailure("usage", `auth login cannot ask here: pipe the credential in with ${s.bin} auth login --token-stdin. Nothing was stored.`, { next: [{ text: `${s.bin} auth login --token-stdin` }] }), globals);
      } else credential = await readHidden(s.io.stdin, s.io.stderr, `Paste the credential for ${untrusted(shownUrl(target.baseUrl), "terminal")} (it is not shown): `);
      storeCredential(configDir, profile, credential, target);
      const file = join(configDir, "profiles.json");
      if (jsonMode(s, globals)) out(s, `${jsonText({ stored: true, profile, file, origin: shownUrl(target.baseUrl) }, 2)}\n`);
      else err(s, `Stored the credential in profile ${untrusted(profile, "terminal")} (${untrusted(file, "terminal")}, readable by you only), for ${untrusted(shownUrl(target.baseUrl), "terminal")}.\n${s.identity.credentialEnv} still wins over it when set.\n`);
      return EXIT.ok;
    }
    if (sub === "status") {
      const deadline = createDeadline(globals.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const target = await targetOf(s, globals);
      const result = await authStatus({
        table: withUserAgent(s.deps.table, s.agent),
        sdk: s.deps.sdk,
        target,
        consent: consentOf(globals, false),
        deadline,
        surface: "cli",
        newId: s.deps.newId ?? (() => crypto.randomUUID()),
        ...(globals.retries !== undefined ? { maxRetries: globals.retries } : {}),
        ...(s.deps.warnings ? { warnings: s.deps.warnings } : {}),
      });
      if (!result.ok) return fail(s, result.failure, globals);
      const data = result.data;
      if (jsonMode(s, globals)) out(s, `${jsonText(data, 2)}\n`);
      else {
        out(s, `credential: ${data.source === "env" ? data.env : data.source === "profile" ? `profile ${untrusted(data.profile ?? "default", "terminal")}` : data.source}\nbase URL:   ${untrusted(data.baseUrl, "terminal")}\nvalid:      ${data.valid === true ? `yes (checked with ${data.checkedWith ?? "a read"})` : data.valid === "not-checked" ? "not checked: the API has no read without arguments" : "no"}\n`);
        if (s.identity.auth.fallback) err(s, `note: the spec declares no credential scheme; the credential is sent as ${typeof s.identity.auth.fallback.placement === "string" ? "a bearer token" : `the ${s.identity.auth.fallback.placement.header} header`}.\n`);
      }
      return EXIT.ok;
    }
    if (sub === "logout") {
      const removed = forgetCredential(configDir, profile);
      if (jsonMode(s, globals)) out(s, `${jsonText({ removed, profile }, 2)}\n`);
      else err(s, removed ? `Removed profile ${untrusted(profile, "terminal")}.\n` : `There is no stored profile ${untrusted(profile, "terminal")}.\n`);
      return EXIT.ok;
    }
  } catch (error) {
    return fail(s, failureOf(error), globals);
  }
  return fail(s, makeFailure("usage", `auth takes login, status or logout${sub ? `, not ${JSON.stringify(sub.slice(0, 40))}` : ""}. Nothing was sent.`, { next: [{ text: `${s.bin} auth login --token-stdin` }, { text: `${s.bin} auth status` }] }), globals);
}

async function contextCommand(s: Session, words: readonly string[], globals: GlobalFlags): Promise<number> {
  const rows = s.deps.table.context;
  const sub = words[0] ?? "show";
  try {
    const profiles = readProfiles(configDirOf(s.identity, s.io.env));
    const profileName = profileNameOf(s, globals);
    const values = resolveContext(rows, s.io.env, s.io.cwd, s.bin, profiles[profileName]);
    if (sub === "show") {
      const shown = rows.map((row) => ({ name: row.name, flag: row.flag, env: row.env, ...(values[row.name] ? { value: values[row.name]!.value, source: values[row.name]!.source } : {}) }));
      if (jsonMode(s, globals)) out(s, `${jsonText(shown, 2)}\n`);
      else if (!rows.length) out(s, "This API has no context values.\n");
      else out(s, shown.map((row) => `${row.name}  ${row.value !== undefined ? `${untrusted(row.value, "terminal", { maxChars: 200 })} (from ${row.source})` : "(not set)"}  set with ${row.flag}, ${row.env} or ${s.bin} context set ${row.name}=<value>`).join("\n") + "\n");
      return EXIT.ok;
    }
    if (sub === "set" || sub === "clear") {
      const pairs = words.slice(1);
      if (sub === "set" && !pairs.length) return fail(s, makeFailure("usage", "context set takes name=value. Nothing was written."), globals);
      const names = sub === "clear" && !pairs.length ? rows.map((row) => row.name) : pairs.map((pair) => pair.split("=")[0]!);
      for (const [at, name] of names.entries()) {
        if (!rows.some((row) => row.name === name)) {
          const near = closest(name, rows.map((row) => row.name));
          return fail(s, makeFailure("usage", `${JSON.stringify(name.slice(0, 40))} is not a context value of this API${near.length ? `; did you mean ${near.join(", ")}?` : "."} Nothing was written.`), globals);
        }
        const value = sub === "set" ? pairs[at]!.slice(name.length + 1) : undefined;
        if (sub === "set" && (!pairs[at]!.includes("=") || value === "")) return fail(s, makeFailure("usage", `context set ${name} needs a value: ${name}=<value>. Nothing was written.`), globals);
        const file = setContext(s.io.cwd, s.bin, name, value);
        err(s, `${sub === "set" ? "Set" : "Cleared"} ${name} in ${untrusted(file, "terminal")}.\n`);
      }
      return EXIT.ok;
    }
  } catch (error) {
    return fail(s, failureOf(error), globals);
  }
  return fail(s, makeFailure("usage", `context takes show, set or clear, not ${JSON.stringify(sub.slice(0, 40))}. Nothing was sent.`), globals);
}

/* ------------------------------------------------------------------------
 * One operation
 * --------------------------------------------------------------------- */


function plannedText(planned: PlannedRequest): string {
  const lines = [`${planned.method} ${untrusted(planned.url, "terminal", { maxChars: 2000 })}`];
  for (const [name, value] of Object.entries(planned.headers)) lines.push(`${untrusted(name, "terminal")}: ${untrusted(value, "terminal", { maxChars: 400 })}`);
  if (planned.body !== undefined) lines.push("", jsonText(planned.body, 2));
  return `${lines.join("\n")}\n`;
}

function streamText(value: unknown): string {
  return `${typeof value === "string" ? untrusted(value, "terminal", { maxChars: 100_000 }) : jsonText(value)}\n`;
}

const USAGE_REASONS: ReadonlySet<string> = new Set(["usage", "validation", "context_missing"]);

/** What to run after a usage failure: the commands that list valid ids for the path arguments, then the command itself. */
function usageNext(row: OperationRow): Failure["next"] {
  const steps: Failure["next"] = [];
  for (const feed of row.links?.feeds ?? []) if (feed.input.startsWith("path:") && !steps.some((step) => step.op === feed.from)) steps.push({ op: feed.from, args: {} });
  if (row.links?.list && !steps.some((step) => step.op === row.links!.list)) steps.push({ op: row.links.list, args: {} });
  return [{ op: row.key, args: {} }, ...steps];
}

/**
 * The recovery of a not-found on an item route that has no list to look the id up in: the command of the same group
 * that creates this resource (same response type), which is where such ids come from. Empty when there is none.
 */
async function idSource(s: Session, row: OperationRow): Promise<Failure["next"]> {
  if (!/\}$/.test(row.path) || !row.response.type) return [];
  const at = row.cli.path.slice(0, -1).join(" ");
  const group = s.deps.table.groups.find((entry) => entry.path.join(" ") === at);
  const shape = JSON.stringify(row.response.type);
  for (const key of group?.operations ?? []) {
    if (key === row.key) continue;
    const sibling = await s.deps.table.operation(key).catch(() => undefined);
    if (sibling?.kind === "create" && sibling.cli.path.length && JSON.stringify(sibling.response.type) === shape) {
      return [{ text: `check the id: the ids ${row.cli.path.join(" ")} takes come from ${s.bin} ${sibling.cli.path.join(" ")}` }];
    }
  }
  return [];
}

/** The debug line naming where the credential and the base URL came from (the winner of each layer). */
function sourcesLine(s: Session, target: ResolvedTarget): string {
  const credential = target.credential;
  const from = !credential
    ? "none"
    : credential.source === "env"
      ? `${credential.env} (environment)`
      : credential.source === "profile"
        ? `profile ${untrusted(target.profile ?? "default", "terminal")} (${s.identity.credentialEnv} not set)`
        : "stdin (--token-stdin)";
  const base = { flag: "--base-url", env: s.identity.baseUrlEnv, project: `the project file ${untrusted(projectOf(s)?.file ?? "", "terminal")}`, profile: `profile ${untrusted(target.profile ?? "default", "terminal")}`, spec: "the spec's default" }[target.baseUrlSource];
  return `debug: credential from ${from}; base URL ${untrusted(shownUrl(target.baseUrl), "terminal")} from ${base}\n`;
}

async function runOperation(s: Session, row: OperationRow, rest: readonly string[], viaAlias: readonly string[] | undefined): Promise<number> {
  const pre = parseGlobals(rest);
  const preGlobals = pre.globals;
  // An old spelling warns once, even when the command stops before invoke(); invoke() records it for its own result.
  const aliasWarnings = (): Warning[] => (viaAlias ? warningsFor(row, { alias: viaAlias.join(" ") }, s.deps.warnings ?? PROCESS_WARNINGS) : []);
  const types = await typesOf(s.deps.table, row);
  if (preGlobals.help) {
    out(s, preGlobals.json ? `${jsonText(schemaCommand(s.bin, row, types), 2)}\n` : leafHelp(s.identity, row, types, { all: preGlobals.all, examples: await s.commands.examples(row.key) }));
    return EXIT.ok;
  }
  let contextValues;
  try {
    const profiles = readProfiles(configDirOf(s.identity, s.io.env));
    const profileName = profileNameOf(s, preGlobals);
    contextValues = resolveContext(s.deps.table.context, s.io.env, s.io.cwd, s.bin, profiles[profileName]);
  } catch (error) {
    return fail(s, failureOf(error), preGlobals, row, { warnings: aliasWarnings() });
  }
  const parsed = parseLeaf(row, rest, { readStdin: () => readStdinText(s), readFile: (path) => readFileSync(path, "utf8") }, contextValues, types);
  if (!parsed.ok) {
    if (s.agent !== undefined) err(s, leafHelp(s.identity, row, types, { all: true, examples: await s.commands.examples(row.key) }));
    const failure = parsed.failure.next.length ? parsed.failure : { ...parsed.failure, next: usageNext(row) };
    return fail(s, failure, preGlobals, row, { warnings: aliasWarnings() });
  }
  const { globals, raw, contextUsed } = parsed.parsed;
  // A required field a context parameter fills and nothing gave (no flag, no context value, no key of the --data
  // object): exit 2 with the three ways to set it.
  const inData = (input: InputRow): boolean => input.in === "body" && isPlainObject(raw.body) && Object.hasOwn(raw.body, input.wire);
  for (const input of row.inputs) {
    if (!input.required || !input.context || raw.values[input.id] !== undefined || inData(input)) continue;
    const context = s.deps.table.context.find((entry) => entry.name === input.context);
    return fail(s, makeFailure("context_missing", `${row.cli.path.join(" ")} needs ${input.context}: pass ${input.flag ?? context?.flag}, set ${context?.env ?? "its variable"}, or run ${s.bin} context set ${input.context}=<value>. Nothing was sent.`, {
      next: [{ text: `${s.bin} context set ${input.context}=<value>` }, { op: row.key, args: {} }],
    }), globals, row, { warnings: aliasWarnings() });
  }
  let target: ResolvedTarget;
  try {
    target = await targetOf(s, globals);
  } catch (error) {
    return fail(s, failureOf(error), globals, row, { warnings: aliasWarnings() });
  }
  const debug = globals.debug || s.io.env[s.identity.cliEnv.debug] === "1";
  if (debug) err(s, sourcesLine(s, target));
  if (row.safety.class !== "read" && !globals.quiet) {
    for (const [name, value] of Object.entries(contextUsed)) err(s, `using ${name}=${untrusted(value.value, "terminal", { maxChars: 120 })} from ${value.source === "project" ? `.${s.bin}/context.json` : value.source === "env" ? s.deps.table.context.find((entry) => entry.name === name)?.env ?? "the environment" : "the profile"}\n`);
  }
  // The values of the path arguments, for a not-found headline ("no such order (id ord_1)").
  const subject = row.inputs.filter((input) => input.position !== undefined && raw.values[input.id] !== undefined).map((input) => `${input.wire} ${String(raw.values[input.id])}`).join(", ");
  const json = jsonMode(s, globals);
  const prompt = canPrompt({ stdin: s.io.stdin, stderr: s.io.stderr, stdoutIsTty: s.stdoutIsTty }, { ...(s.agent !== undefined ? { agent: s.agent } : {}), noInput: globals.noInput });
  const deadline: Deadline = createDeadline(globals.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signals = trapSignals(deadline, s.io.proc ?? process, s.io.stdout);
  const outputKind = outputMode(globals, { stdoutIsTty: s.stdoutIsTty, ...(s.agent !== undefined ? { agent: s.agent } : {}) }, row);
  // --jsonl prints a list's rows as each page arrives, not after the last one.
  let streamed = 0;
  const onRows = outputKind === "jsonl" && !globals.dryRun ? (rows: unknown[]): void => {
    for (const item of rows) out(s, `${jsonText(pickFields(item, globals.fields))}\n`);
    streamed += rows.length;
  } : undefined;
  try {
    const mode: InvokeContext["mode"] = row.response.kind === "sse" ? "stream" : row.page && !globals.raw ? "collect" : "call";
    const ctx: InvokeContext = {
      table: withUserAgent(s.deps.table, s.agent),
      sdk: s.deps.sdk,
      target,
      consent: consentOf(globals, prompt),
      deadline,
      surface: "cli",
      mode,
      ...(mode === "collect"
        ? { paging: { ...(globals.limit !== undefined ? { limit: globals.limit } : {}), all: globals.all, ...(globals.pageSize !== undefined ? { pageSize: globals.pageSize } : {}), ...(globals.next !== undefined ? { next: globals.next } : {}), maxAll: globals.maxAll, ...(onRows ? { onRows } : {}) } }
        : {}),
      dryRun: globals.dryRun,
      ...(globals.idempotencyKey !== undefined ? { idempotencyKey: globals.idempotencyKey } : {}),
      ...(globals.retries !== undefined ? { maxRetries: globals.retries } : {}),
      strip: false,
      newId: s.deps.newId ?? (() => crypto.randomUUID()),
      ...(viaAlias ? { alias: viaAlias.join(" ") } : {}),
      ...(s.deps.warnings ? { warnings: s.deps.warnings } : {}),
    };
    // One call (--raw) has no paging walk to send --page-size, so it goes out as the row's page-size field; dropping
    // it would send a request the caller did not ask for.
    const sizeId = mode === "call" && globals.pageSize !== undefined ? row.page?.limit : undefined;
    const args: RawArgs = sizeId !== undefined && raw.values[sizeId] === undefined ? { ...raw, values: { ...raw.values, [sizeId]: globals.pageSize } } : raw;
    let result: CommandResult = await invoke(row, args, ctx);
    let warnings: Warning[] = [...result.meta.warnings];
    // The gate refused for want of consent and a person can answer: ask, then let the gate decide again.
    if (!result.ok && result.failure.reason === "confirmation_required" && prompt) {
      const request = (result.failure.detail as { request?: ApprovalRequest } | undefined)?.request;
      if (request) {
        for (const warning of warnings) if (!globals.quiet || warning.kind === "alias") err(s, renderWarning(warning, json));
        warnings = [];
        const answer = await confirmRequest({ stdin: s.io.stdin, stderr: s.io.stderr, stdoutIsTty: s.stdoutIsTty }, request);
        if (!answer.yes) {
          err(s, answer.interrupted ? "\nInterrupted. Not sent.\n" : "Not sent.\n");
          return answer.interrupted ? EXIT.interrupted : EXIT.usage;
        }
        result = await invoke(row, args, { ...ctx, consent: consentOf({ ...globals, yes: true }, true, answer.typed), warnings: ctx.warnings ?? PROCESS_WARNINGS });
        warnings = [...result.meta.warnings];
      }
    }
    if (debug) {
      err(s, `debug: ${row.method.toUpperCase()} ${untrusted(shownUrl(target.baseUrl), "terminal")}${row.path}: ${result.ok ? "ok" : result.failure.reason}, status ${result.meta.status ?? "none"}, ${result.meta.attempts} attempt(s), ${Math.round(deadline.elapsedMs())} ms${result.meta.requestId ? `, request id ${untrusted(result.meta.requestId, "terminal")}` : ""}\n`);
    }
    if (!result.ok) {
      if (USAGE_REASONS.has(result.failure.reason) && result.failure.sent === "none") {
        if (s.agent !== undefined) err(s, leafHelp(s.identity, row, types, { all: true, examples: await s.commands.examples(row.key) }));
        if (!result.failure.next.length) result = { ...result, failure: { ...result.failure, next: usageNext(row) } };
      }
      if (result.failure.reason === "not_found" && !result.failure.next.length) result = { ...result, failure: { ...result.failure, next: await idSource(s, row) } };
      const code = await fail(s, result.failure, globals, row, { warnings, ...(subject ? { subject } : {}) });
      return signals.code ?? code;
    }
    // An answer that breaks the spec is said out loud: a malformed 200 must not read as an empty list.
    if (result.meta.drift?.length) warnings.push(driftWarning(row, result.meta.drift));
    for (const warning of warnings) if (!globals.quiet || warning.kind === "alias") err(s, renderWarning(warning, json));
    if (globals.dryRun) {
      const planned = result.meta.planned;
      if (planned) out(s, json ? `${jsonText({ outcome: "planned", ...planned }, s.stdoutIsTty ? 2 : undefined)}\n` : plannedText(planned));
      return EXIT.ok;
    }
    if (mode === "stream") {
      try {
        for await (const event of result.data as AsyncIterable<unknown>) out(s, json ? `${jsonText(event)}\n` : streamText(event));
      } catch (error) {
        return fail(s, failureOf(error), globals, row);
      }
      return signals.code ?? EXIT.ok;
    }
    if (row.response.kind === "bytes") {
      // A bytes answer goes to stdout as the API sent it, on a plain run and under --raw (the API's own body). Any other
      // JSON output (--json, --jsonl, an agent) cannot carry raw bytes: it prints {bytes, media}, the size and media
      // type, the shape the MCP server gives.
      if ((!json || globals.raw) && (result.data instanceof Uint8Array || result.data instanceof ArrayBuffer)) {
        s.io.stdout.write(result.data instanceof ArrayBuffer ? new Uint8Array(result.data) : result.data);
        return EXIT.ok;
      }
      if (json) {
        out(s, `${jsonText(bytesSummary(result.data, row.response.media), outputKind === "json" && s.stdoutIsTty ? 2 : undefined)}\n`);
        return signals.code ?? EXIT.ok;
      }
    }
    if (globals.fields?.length && !globals.raw && !globals.quiet) {
      const items = listItems(row, result.data) ?? (Array.isArray(result.data) ? result.data : [result.data]);
      const missing = unmatchedFields(items, globals.fields);
      const message = `--fields ${missing.map((field) => untrusted(field, "terminal", { maxChars: 80 })).join(",")} matched no field of the result`;
      if (missing.length) err(s, json ? `${jsonText({ warning: { kind: "fields", message } })}\n` : `warning: ${message}\n`);
    }
    // Rows --jsonl already printed page by page are not printed again.
    if (!(onRows && mode === "collect" && streamed === (Array.isArray(result.data) ? result.data.length : -1))) {
      out(s, renderResult(result, row, outputKind, globals, s.now, { pretty: s.stdoutIsTty }));
    }
    // A collected list's next is this kit's token, which --next takes; one page (--raw) prints the API's body as it came.
    const next = result.meta.page?.input === undefined ? result.meta.page?.next : undefined;
    if (typeof next === "string" && next && (outputKind === "table" || outputKind === "tsv") && !globals.quiet) {
      err(s, `more rows: ${commandLine(s.bin, row, {}, ["--next", next])}\n`);
    }
    return signals.code ?? EXIT.ok;
  } finally {
    signals.dispose();
  }
}

/* ------------------------------------------------------------------------
 * The entry
 * --------------------------------------------------------------------- */

export async function runCli(io: CliIo, deps: CliDeps): Promise<number> {
  const identity = deps.table.identity;
  const commands = deps.commands ?? commandsFromTable({ operations: await (async () => {
    const rows: OperationRow[] = [];
    for await (const row of deps.table.all()) rows.push(row);
    return rows;
  })() });
  const s: Session = {
    io,
    deps,
    identity,
    bin: identity.bins.cli,
    agent: detectAgent(io.env),
    stdoutIsTty: Boolean(io.stdout.isTTY),
    root: treeOf(commands.leaves()),
    commands,
    now: io.now?.() ?? Date.now(),
  };
  let globals = emptyGlobals();
  try {
    const argv = io.argv;
    if (argv[0] === "__complete") {
      const words = argv.slice(1);
      const found = await completeWords(s.root, words, deps.table, async (row) => typesOf(deps.table, row!), BUILTINS);
      out(s, found.length ? `${found.join("\n")}\n` : "");
      return EXIT.ok;
    }
    // The first command word decides between the CLI's own commands and the API's.
    const first = (() => {
      for (let at = 0; at < argv.length; at += 1) {
        const token = argv[at]!;
        if (token === "--") return undefined;
        if (token.startsWith("-") && token !== "-") {
          if (!token.includes("=") && globalTakesValue(token)) at += 1;
          continue;
        }
        return { word: token, at };
      }
      return undefined;
    })();
    const named = first && (BUILTINS as readonly string[]).includes(first.word) && !s.root.children.some((child) => child.name === first.word) ? first.word : undefined;
    // An old spelling that starts with a builtin's name still runs its command: GitHub's legacy `search repos` is
    // `search-api repositories list` now, and an exact old spelling wins over `search <words>`.
    const shadowed = named && named !== "help" && named !== "version" ? await resolveCommand(s.root, argv, s.commands, { takesValue: globalTakesValue, isGlobal: isGlobalFlag }) : undefined;
    const builtin = shadowed?.kind === "leaf" && shadowed.viaAlias !== undefined ? undefined : named;
    if (builtin || !first) {
      const parsed = parseGlobals(first ? [...argv.slice(0, first.at), ...argv.slice(first.at + 1)] : argv);
      globals = parsed.globals;
      if (parsed.failure) return await fail(s, parsed.failure, globals);
      const words = parsed.rest.filter((token) => token !== "--");
      const flags = words.filter((token) => token.startsWith("-"));
      const plain = words.filter((token) => !token.startsWith("-"));
      if (!builtin) {
        // --version prints the version alone, for scripts; `version` says more.
        if (globals.version) {
          out(s, `${identity.version}\n`);
          return EXIT.ok;
        }
        if (flags.length) return await fail(s, makeFailure("usage", `unknown flag ${flags[0]!.split("=")[0]}${closest(flags[0]!.replace(/^--/, ""), GLOBAL_FLAGS.map((flag) => flag.flag.slice(2))).map((name) => ` (did you mean --${name}?)`)[0] ?? ""}. Nothing was sent.`), globals);
        return await helpFor(s, [], globals);
      }
      // --help on a builtin prints its help and runs nothing (auth login --help must not read stdin).
      const builtinPage = globals.help && builtin !== "help" ? builtinHelp(identity, builtin) : undefined;
      if (builtinPage !== undefined) {
        out(s, builtinPage);
        return EXIT.ok;
      }
      if (flags.length && builtin !== "auth" && builtin !== "context") return await fail(s, makeFailure("usage", `unknown flag ${flags[0]!.split("=")[0]} for ${s.bin} ${builtin}. Nothing was sent.`), globals);
      switch (builtin) {
        case "help":
          return await helpFor(s, plain, globals);
        case "version":
          out(s, globals.json ? `${jsonText({ bin: s.bin, version: identity.version, api: identity.apiVersion })}\n` : `${s.bin} ${identity.version} (API ${untrusted(identity.apiVersion, "terminal")})\n`);
          return EXIT.ok;
        case "auth":
          return await authCommand(s, plain, globals);
        case "context":
          return await contextCommand(s, plain, globals);
        case "completion": {
          const shell = plain[0] as Shell | undefined;
          if (!shell || !SHELLS.includes(shell)) return await fail(s, makeFailure("usage", `completion takes one of ${SHELLS.join(", ")}. Nothing was sent.`), globals);
          out(s, completionScript(shell, s.bin));
          return EXIT.ok;
        }
        case "search": {
          if (!plain.length) return await fail(s, makeFailure("usage", `search takes words to look for, as in ${s.bin} search list customers. Nothing was sent.`), globals);
          const found = await searchCommands(deps.table, plain.join(" "), globals.limit ?? 10);
          if (jsonMode(s, globals)) out(s, `${jsonText(found.map((entry) => ({ command: `${s.bin} ${entry.path.join(" ")}`, ...(entry.summary ? { summary: entry.summary } : {}) })), 2)}\n`);
          else out(s, found.length ? `${found.map((entry) => `${s.bin} ${entry.path.join(" ")}${entry.summary ? `  ${entry.summary}` : ""}`).join("\n")}\n` : "No command matches.\n");
          return EXIT.ok;
        }
        case "schema": {
          const resolved = await resolveCommand(s.root, plain, s.commands, { takesValue: globalTakesValue, isGlobal: isGlobalFlag });
          if (resolved.kind !== "leaf") {
            return await fail(s, resolved.kind === "unknown" ? unknownCommand(s, resolved.at, resolved.word, resolved.suggestions) : makeFailure("usage", `schema takes a command, as in ${s.bin} schema ${[...resolved.node.path, resolved.node.children[0]?.name ?? "<command>"].join(" ")}. Nothing was sent.`), globals);
          }
          const row = await deps.table.operation(resolved.op);
          if (!row) return await fail(s, makeFailure("internal", `the kit table has no operation ${resolved.op}`), globals);
          out(s, `${jsonText(schemaCommand(s.bin, row, await typesOf(deps.table, row)), 2)}\n`);
          return EXIT.ok;
        }
      }
    }
    const resolved = await resolveCommand(s.root, argv, s.commands, { takesValue: globalTakesValue, isGlobal: isGlobalFlag });
    if (resolved.kind === "unknown") {
      globals = parseGlobals(resolved.rest).globals;
      return await fail(s, unknownCommand(s, resolved.at, resolved.word, resolved.suggestions), globals);
    }
    if (resolved.kind === "group") {
      const parsed = parseGlobals(resolved.rest);
      globals = parsed.globals;
      const unknownFlag = parsed.rest.find((token) => token.startsWith("-") && token !== "--");
      if (unknownFlag) return await fail(s, makeFailure("usage", `unknown flag ${unknownFlag.split("=")[0]} for ${s.bin} ${resolved.node.path.join(" ")}: name a command first. Nothing was sent.`, { next: [{ text: `${s.bin} ${resolved.node.path.join(" ")} --help` }] }), globals);
      out(s, await groupHelp(identity, resolved.node, deps.table, { all: globals.all }));
      return EXIT.ok;
    }
    const row = await deps.table.operation(resolved.op);
    if (!row) return await fail(s, makeFailure("internal", `the kit table has no operation ${resolved.op}`), globals);
    return await runOperation(s, row, resolved.rest, resolved.viaAlias);
  } catch (error) {
    return await fail(s, failureOf(error), globals);
  }
}

/** The node of a command path, for a front that wants to check one exists (tests, the docs). */
export function commandAt(root: GroupNode, path: readonly string[]): boolean {
  return nodeAt(root, path)?.kind === "leaf";
}

