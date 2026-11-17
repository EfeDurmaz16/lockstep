import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fetchBytes, sha256Hex, writeCache, type FetchOptions } from "./fetch.js";
import { sizeBand } from "./manifest.js";
import type { GateCandidate, GateManifest, GateSpec } from "./types.js";

const run = promisify(execFile);
const COMMIT = /^[0-9a-f]{40}$/;

/** A source URL split into the repository that owns it, when the host lets us pin a commit. */
export interface RepoRef {
  host: "github" | "gitlab";
  /** Clone URL for `git ls-remote`. */
  remote: string;
  ref: string;
  path: string;
  /** Raw URL of any file in the repository at a given ref. */
  fileUrl: (ref: string, path: string) => string;
}

export function repoRefOf(url: string): RepoRef | undefined {
  const github = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url);
  if (github) {
    const [, owner, repo, ref, path] = github as unknown as [string, string, string, string, string];
    return {
      host: "github",
      remote: `https://github.com/${owner}/${repo}.git`,
      ref,
      path,
      fileUrl: (next, file) => `https://raw.githubusercontent.com/${owner}/${repo}/${next}/${file}`,
    };
  }
  const gitlab = /^https:\/\/gitlab\.com\/(.+?)\/-\/raw\/([^/]+)\/(.+)$/.exec(url);
  if (gitlab) {
    const [, project, ref, path] = gitlab as unknown as [string, string, string, string];
    return {
      host: "gitlab",
      remote: `https://gitlab.com/${project}.git`,
      ref,
      path,
      fileUrl: (next, file) => `https://gitlab.com/${project}/-/raw/${next}/${file}`,
    };
  }
  return undefined;
}

/** Resolve a branch or tag to a commit with `git ls-remote`, which reads refs without the REST API. */
export async function resolveCommit(remote: string, ref: string): Promise<string> {
  if (COMMIT.test(ref)) return ref;
  const { stdout } = await run("git", ["ls-remote", remote, ref, `refs/heads/${ref}`, `refs/tags/${ref}`], {
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return pickCommit(stdout, ref, remote);
}

/**
 * Choose the commit for exactly `ref` from `git ls-remote` output. ls-remote patterns
 * match by suffix, so `master` also matches `refs/heads/someone/master`; only an exact
 * branch, tag or HEAD name counts. A peeled tag wins over the tag object.
 */
export function pickCommit(lsRemote: string, ref: string, remote = "remote"): string {
  const rows = lsRemote
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit, name] = line.split(/\s+/);
      return { commit: commit ?? "", name: name ?? "" };
    });
  const wanted = ref === "HEAD" ? ["HEAD"] : [`refs/tags/${ref}^{}`, `refs/heads/${ref}`, `refs/tags/${ref}`];
  for (const name of wanted) {
    const row = rows.find((candidate) => candidate.name === name);
    if (row && COMMIT.test(row.commit)) return row.commit;
  }
  throw new Error(`git ls-remote ${remote} has no branch or tag named exactly ${ref}`);
}

/** Read the declared format and OpenAPI or Swagger version. Undefined means "not an OpenAPI document". */
export function describeDocument(bytes: Buffer): { format: "json" | "yaml"; openapi: string; license?: string } | undefined {
  const head = bytes.subarray(0, 256 * 1024).toString("utf8").replace(/^﻿/, "");
  const format = head.trimStart().startsWith("{") ? "json" : "yaml";
  if (format === "json") {
    let parsed: { openapi?: unknown; swagger?: unknown; info?: { license?: { name?: unknown } } };
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      return undefined;
    }
    const version = typeof parsed.openapi === "string" ? parsed.openapi : typeof parsed.swagger === "string" ? parsed.swagger : undefined;
    if (!version) return undefined;
    const license = parsed.info?.license?.name;
    return { format, openapi: version, ...(typeof license === "string" ? { license } : {}) };
  }
  if (/^\s*</.test(head)) return undefined;
  const version = /^(?:openapi|swagger)\s*:\s*["']?([0-9][0-9.]*)/m.exec(head)?.[1];
  if (!version) return undefined;
  const license = /^\s{2,4}license\s*:\s*\n\s+name\s*:\s*["']?([^"'\n]+)/m.exec(head)?.[1]?.trim();
  return { format, openapi: version, ...(license ? { license } : {}) };
}

/** Name a license from its text. Unknown text is reported as such, never guessed. */
export function licenseName(textBody: string): string {
  const body = textBody.slice(0, 4000);
  if (/Apache License/i.test(body)) return "Apache-2.0";
  if (/Permission is hereby granted, free of charge/i.test(body)) return "MIT";
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(body)) return "AGPL-3.0";
  if (/GNU GENERAL PUBLIC LICENSE/i.test(body)) return "GPL";
  if (/Mozilla Public License/i.test(body)) return "MPL-2.0";
  if (/CC0|Creative Commons Zero|No Copyright/i.test(body)) return "CC0-1.0";
  if (/Creative Commons Attribution/i.test(body)) return "CC-BY";
  if (/Redistribution and use in source and binary forms/i.test(body)) return "BSD";
  if (/Functional Source License/i.test(body)) return "FSL";
  return "custom terms";
}

async function repoLicense(ref: RepoRef, commit: string, options: FetchOptions): Promise<string> {
  for (const name of ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENSE-MIT", "COPYING", "license"]) {
    try {
      const bytes = await fetchBytes(ref.fileUrl(commit, name), { ...options, attempts: 1, timeoutMs: 20_000 });
      return `${licenseName(bytes.toString("utf8"))} (${name} at the pinned commit)`;
    } catch {
      continue;
    }
  }
  return "no LICENSE file at the pinned commit";
}

export type PinOutcome = { ok: true; spec: GateSpec } | { ok: false; id: string; reason: string };

/** Freeze one candidate: resolve its commit when the host allows, fetch, hash, cache and describe it. */
export async function pinCandidate(candidate: GateCandidate, cacheDir: string, options: FetchOptions = {}): Promise<PinOutcome> {
  try {
    const ref = repoRefOf(candidate.url);
    const commit = ref ? await resolveCommit(ref.remote, ref.ref) : undefined;
    const url = ref && commit ? ref.fileUrl(commit, ref.path) : candidate.url;
    const bytes = await fetchBytes(url, options);
    const document = describeDocument(bytes);
    if (!document) return { ok: false, id: candidate.id, reason: "body is not an OpenAPI or Swagger document" };
    const sha256 = sha256Hex(bytes);
    writeCache(cacheDir, sha256, document.format, bytes);
    const repo = !ref || !commit
      ? "provider terms; fetched by hash, not redistributed"
      : ref.remote.includes("/APIs-guru/openapi-directory.git")
        ? "APIs.guru collection, CC0-1.0 for the collection; the spec stays under provider terms"
        : await repoLicense(ref, commit, options);
    const license = [document.license ? `spec info.license: ${document.license}` : undefined, `repo: ${repo}`]
      .filter(Boolean)
      .join("; ");
    return {
      ok: true,
      spec: {
        id: candidate.id,
        name: candidate.name,
        url,
        pin: commit ? "commit" : "content",
        ...(commit ? { commit } : {}),
        sha256,
        bytes: bytes.byteLength,
        band: sizeBand(bytes.byteLength),
        format: document.format,
        openapi: document.openapi,
        category: candidate.category,
        license,
        ...(candidate.smoke ? { smoke: true as const } : {}),
        ...(candidate.why ? { why: candidate.why } : {}),
      },
    };
  } catch (error) {
    return { ok: false, id: candidate.id, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** True when a pinned entry was frozen from this candidate URL (the same URL, or the same file at a resolved commit). */
export function sameSource(candidateUrl: string, kept: GateSpec): boolean {
  if (kept.url === candidateUrl) return true;
  const ref = repoRefOf(candidateUrl);
  return Boolean(ref && kept.commit && ref.fileUrl(kept.commit, ref.path) === kept.url);
}

/** Pin candidates in order, keeping at most `limit` successes. Failures are returned, never dropped in silence. */
export async function pinCandidates(
  candidates: GateCandidate[],
  options: { cacheDir: string; version: string; limit?: number; concurrency?: number; previous?: GateManifest; fetch?: FetchOptions },
): Promise<{ manifest: GateManifest; failures: { id: string; reason: string }[] }> {
  const previous = new Map(options.previous?.specs.map((spec) => [spec.id, spec]));
  const outcomes: PinOutcome[] = new Array(candidates.length);
  let fresh = 0;
  let next = 0;
  const worker = async () => {
    while (next < candidates.length) {
      const index = next;
      next += 1;
      const candidate = candidates[index] as GateCandidate;
      const kept = previous.get(candidate.id);
      // An entry that is already pinned stays frozen unless its source URL changed.
      if (kept && sameSource(candidate.url, kept)) {
        const { smoke: _smoke, ...rest } = kept;
        outcomes[index] = {
          ok: true,
          spec: { ...rest, name: candidate.name, category: candidate.category, ...(candidate.smoke ? { smoke: true as const } : {}), ...(candidate.why ? { why: candidate.why } : {}) },
        };
        continue;
      }
      outcomes[index] = await pinCandidate(candidate, options.cacheDir, options.fetch);
      fresh += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 6) }, worker));
  const specs: GateSpec[] = [];
  const failures: { id: string; reason: string }[] = [];
  for (const outcome of outcomes) {
    if (!outcome.ok) failures.push({ id: outcome.id, reason: outcome.reason });
    else if (options.limit === undefined || specs.length < options.limit) specs.push(outcome.spec);
  }
  // Re-running pin with nothing new to freeze must not touch the manifest at all.
  const pinnedAt = fresh === 0 && options.previous ? options.previous.pinnedAt : new Date().toISOString();
  return { manifest: { format: 1, version: options.version, pinnedAt, specs }, failures };
}
