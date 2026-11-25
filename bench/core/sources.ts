// Pinned sources: a public repo at one commit, fetched once into the bench cache and handed to a tool
// as a local path. fleet clones github:org/repo#<ref> with `git clone --branch <ref>`, which takes a
// branch or tag but not a commit sha, so every source bench/data/corpus/fleets.lock.json pins by sha
// was refused and the fleet rows measured nothing. Fetching the pinned commit here (a depth-1 fetch
// by sha, which GitHub serves) gives fleet the same tree, without changing the tool under test.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchCommit } from "./exemplars.js";

export class SourceUnavailable extends Error {}

const inFlight = new Map<string, Promise<string>>();

/** <cache>/sources/<owner>_<repo>@<sha>: the repo's tree at that commit, with .git. Fetched once. */
export function pinnedSource(cacheDir: string, repo: string, sha: string): Promise<string> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return Promise.reject(new SourceUnavailable(`${repo} is not owner/repo`));
  if (!/^[0-9a-f]{40}$/.test(sha)) return Promise.reject(new SourceUnavailable(`${repo}: ${sha} is not a full commit sha`));
  const dir = join(cacheDir, "sources", `${repo.replace("/", "_")}@${sha}`);
  const marker = join(dir, ".bench-source.json");
  if (existsSync(marker)) return Promise.resolve(dir);
  const running = inFlight.get(dir);
  if (running) return running;
  const started = (async () => {
    const tmp = `${dir}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
    try {
      await fetchCommit(repo, sha, tmp);
      writeFileSync(join(tmp, ".bench-source.json"), `${JSON.stringify({ repo, sha }, null, 2)}\n`);
      mkdirSync(join(cacheDir, "sources"), { recursive: true });
      // Another process may have won the race: its tree is the same commit.
      if (existsSync(marker)) rmSync(tmp, { recursive: true, force: true });
      else {
        rmSync(dir, { recursive: true, force: true });
        renameSync(tmp, dir);
      }
      return dir;
    } catch (error) {
      rmSync(tmp, { recursive: true, force: true });
      throw new SourceUnavailable(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.delete(dir);
    }
  })();
  inFlight.set(dir, started);
  return started;
}

export interface PinnedSdk {
  label: string;
  repo: string;
  sha: string;
}

/**
 * fleet's label=source arguments for one pinned org: each source as the local path of its pinned
 * commit. A source that cannot be fetched is named in `missing` and left out of the arguments.
 */
export async function fleetSourceArgs(cacheDir: string, sources: readonly PinnedSdk[]): Promise<{ args: string[]; missing: string[] }> {
  const settled = await Promise.allSettled(sources.map((source) => pinnedSource(cacheDir, source.repo, source.sha)));
  const args: string[] = [];
  const missing: string[] = [];
  settled.forEach((result, index) => {
    const source = sources[index]!;
    if (result.status === "fulfilled") args.push(`${source.label}=${result.value}`);
    else missing.push(`${source.label} (${source.repo}@${source.sha.slice(0, 12)}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)})`);
  });
  return { args, missing };
}
