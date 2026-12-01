// Whether an SDK's own source spells a name. An SDK may rename the API's response fields (created_at to
// createdAt); a docs example that reads `order.createdAt` through such an SDK is right. The response-read check
// asks this before calling a read through an SDK unknown: a name the SDK writes anywhere, or an SDK that converts
// key case at run time, is the SDK's business, not drift.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SOURCE = /\.(?:[cm]?[jt]sx?|d\.ts|py|go|rb|java|kt|php|cs)$/;
const SKIP_DIRS = new Set(["node_modules", ".git", "test", "tests", "__tests__", "examples", "docs"]);
const MAX_FILES = 600;
const MAX_BYTES = 8 * 1024 * 1024;
const CASE_CONVERTER = /camel_?case|camelize|to_?camel|snake_?to_?camel|keys_?to_?camel|camelcase-keys|humps|caseless/i;

interface SdkText {
  text: string;
  convertsCase: boolean;
}

const cache = new Map<string, SdkText>();

function textOf(root: string): SdkText {
  const cached = cache.get(root);
  if (cached) return cached;
  const parts: string[] = [];
  let files = 0;
  let bytes = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || files >= MAX_FILES || bytes >= MAX_BYTES) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (files >= MAX_FILES || bytes >= MAX_BYTES) return;
      const path = join(dir, name);
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!SKIP_DIRS.has(name) && !name.startsWith(".")) walk(path, depth + 1);
      } else if (SOURCE.test(name) || name === "index.d.ts.txt") {
        files += 1;
        bytes += stat.size;
        try {
          parts.push(readFileSync(path, "utf8"));
        } catch {
          // unreadable file: left out
        }
      }
    }
  };
  walk(root, 0);
  const text = parts.join("\n");
  const value = { text, convertsCase: CASE_CONVERTER.test(text) };
  cache.set(root, value);
  return value;
}

/** True when the SDK at `root` writes `name` as a word, or converts key case at run time. */
export function sdkMayName(root: string, name: string): boolean {
  const sdk = textOf(root);
  if (sdk.convertsCase) return true;
  return new RegExp(`(?<![\\w$])${name.replace(/[$]/g, "\\$&")}(?![\\w$])`).test(sdk.text);
}
