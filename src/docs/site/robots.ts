// robots.txt for the docs site reader. Moved (copied) from src/docs-check/source.ts:74-123; the original
// stays wired to docs-check until stage F switches it over and deletes it. The Robots type is declared in
// site/fetcher.ts (stage T0) and re-exported here.
import type { Robots } from "./fetcher.js";

export type { Robots } from "./fetcher.js";

type RobotsRule = Robots["rules"][number];

/**
 * The group for our user agent if one exists, else the `*` group. Longest
 * matching path wins; Allow wins a tie. `*` and `$` in paths are honored.
 */
export function parseRobots(text: string, agent: string): Robots {
  const groups: { agents: string[]; rules: RobotsRule[]; delay?: number }[] = [];
  let current: { agents: string[]; rules: RobotsRule[]; delay?: number } | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "disallow" && value) current.rules.push({ allow: false, path: value });
    if (key === "allow" && value) current.rules.push({ allow: true, path: value });
    if (key === "crawl-delay" && Number.isFinite(Number(value))) current.delay = Number(value) * 1000;
  }
  const product = agent.split("/")[0]!.toLowerCase();
  const mine = groups.find((group) => group.agents.some((name) => name !== "*" && product.includes(name)));
  const chosen = mine ?? groups.find((group) => group.agents.includes("*"));
  return { rules: chosen?.rules ?? [], crawlDelayMs: chosen?.delay };
}

function robotsPattern(path: string): RegExp {
  const anchored = path.endsWith("$");
  const body = (anchored ? path.slice(0, -1) : path)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

export function robotsAllows(robots: Robots, pathWithQuery: string): boolean {
  let best: RobotsRule | undefined;
  for (const rule of robots.rules) {
    if (!robotsPattern(rule.path).test(pathWithQuery)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}
