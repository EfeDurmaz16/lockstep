import { lookup } from "node:dns/promises";

const warned = new Set<string>();

export async function liveHostReachable(host: string, timeoutMs = 2000): Promise<boolean> {
  const probe = lookup(host);
  const timer = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    await Promise.race([probe, timer]);
    return true;
  } catch {
    return false;
  }
}

export function warnOfflineSkip(host: string, tests: string): void {
  if (warned.has(host)) return;
  warned.add(host);
  console.warn(`[offline] skipped live tests (${tests}): ${host} unreachable`);
}
