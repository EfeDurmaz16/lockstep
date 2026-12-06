/**
 * `auth login`, `auth status` and `auth logout` (design-pr7 4.6, 5.6 Credential). The credential is never a flag
 * value: login reads it from stdin (`--token-stdin`, or a pipe) or from a prompt that does not echo, and stores it in
 * the profile file (mode 0600, bound to the origin it is for) through the core's writeProfile. Status makes one cheap
 * read through invoke() and exits 4 when the API answers 401 or 403. Logout removes the profile entry.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { removeProfile, writeProfile, type CredentialSource, type ResolvedTarget } from "../core/credentials.js";
import { FailureError, makeFailure } from "../core/errors.js";
import { invoke, type InvokeContext } from "../core/invoke.js";
import type { CommandResult } from "../core/result.js";
import { shownUrl } from "../core/sanitize.js";
import type { OperationRow, TableSource } from "../core/row.js";

/** A read with no required input that names the caller (me, user, whoami, account), else the first list with none. */
export async function probeOperation(table: Pick<TableSource, "all">): Promise<OperationRow | undefined> {
  let firstList: OperationRow | undefined;
  for await (const row of table.all()) {
    if (row.method.toLowerCase() !== "get" || row.safety.class !== "read" || row.inputs.some((input) => input.required) || row.body?.required) continue;
    if (row.response.kind !== "json" && row.response.kind !== "empty") continue;
    const last = row.path.split("/").filter(Boolean).at(-1)?.toLowerCase() ?? "";
    if (["me", "user", "whoami", "account", "self", "viewer"].includes(last)) return row;
    if (!firstList && (row.kind === "list" || row.page)) firstList = row;
  }
  return firstList;
}

export interface AuthStatus { source: CredentialSource; env: string; baseUrl: string; profile?: string; valid: boolean | "not-checked"; checkedWith?: string }

/**
 * Whether the credential works: one call of the probe operation through invoke() (one page of one row for a list).
 * Fails with auth_missing when there is no credential, and passes the API's 401 or 403 through as the failure.
 */
export async function authStatus(ctx: Omit<InvokeContext, "mode" | "dryRun" | "strip" | "paging">): Promise<CommandResult<AuthStatus>> {
  const identity = ctx.table.identity;
  const base: AuthStatus = {
    source: ctx.target.credential?.source ?? "none",
    env: identity.credentialEnv,
    baseUrl: shownUrl(ctx.target.baseUrl),
    ...(ctx.target.profile !== undefined ? { profile: ctx.target.profile } : {}),
    valid: "not-checked",
  };
  if (!ctx.target.credential && !Object.keys(ctx.target.extra).length) {
    return {
      ok: false,
      failure: makeFailure("auth_missing", `No credential: set ${identity.credentialEnv} or run ${identity.bins.cli} auth login. Nothing was sent.`, { next: [{ text: `${identity.bins.cli} auth login --token-stdin` }], detail: { ...base } }),
      meta: { attempts: 0, waitedMs: 0, warnings: [] },
    };
  }
  const probe = await probeOperation(ctx.table);
  if (!probe) return { ok: true, data: base, meta: { attempts: 0, waitedMs: 0, warnings: [] } };
  const result = await invoke(probe, { values: {} }, { ...ctx, mode: probe.page ? "collect" : "call", paging: { limit: 1, maxAll: 1 }, dryRun: false, strip: false });
  if (!result.ok) {
    if (result.failure.reason === "auth_rejected" || result.failure.reason === "forbidden") result.failure.detail = { ...result.failure.detail, ...base, valid: false, checkedWith: probe.cli.path.join(" ") };
    return result as CommandResult<AuthStatus>;
  }
  return { ok: true, data: { ...base, valid: true, checkedWith: probe.cli.path.join(" ") }, meta: result.meta };
}

/** Reads one line without echo from a terminal. */
export function readHidden(stdin: NodeJS.ReadStream, stderr: NodeJS.WritableStream, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    stderr.write(prompt);
    let text = "";
    const raw = typeof stdin.setRawMode === "function";
    if (raw) stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const done = (error?: Error): void => {
      stdin.off("data", onData);
      if (raw) stdin.setRawMode(false);
      stdin.pause();
      stderr.write("\n");
      if (error) reject(error);
      else resolve(text);
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") return done();
        if (char === "\u0003") return done(new FailureError(makeFailure("interrupted", "auth login was interrupted; nothing was stored")));
        if (char === "\u007f" || char === "\b") text = text.slice(0, -1);
        else text += char;
      }
    };
    stdin.on("data", onData);
  });
}

/** Stores the credential for the profile, bound to the target's origin. Returns the profile name. */
export function storeCredential(configDir: string, profile: string, credential: string, target: Pick<ResolvedTarget, "baseUrl" | "baseUrlSource">): string {
  const token = credential.replace(/\r?\n$/, "").trim();
  if (!token) throw new FailureError(makeFailure("usage", "the credential is empty; nothing was stored"));
  writeProfile(configDir, profile, { credential: token, origin: target.baseUrl, ...(target.baseUrlSource === "flag" || target.baseUrlSource === "env" ? { baseUrl: target.baseUrl } : {}) });
  return profile;
}

export function forgetCredential(configDir: string, profile: string): boolean {
  return removeProfile(configDir, profile);
}
