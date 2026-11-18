// Pinned exemplar clones the docs criteria cite (rubric-docs.md section 2 commits).
import type { ExemplarRef } from "../../core/criterion.js";

const at =
  (repo: string, sha: string) =>
  (path: string, line?: number, note?: string): ExemplarRef => ({ repo, sha, path, ...(line ? { line } : {}), ...(note ? { note } : {}) });

export const ref = {
  openai: at("openai/openai-node", "4517ca801b79a93ccc17826b0b63ba2313355307"),
  stripe: at("stripe/stripe-node", "6237106099542b8e0a3b52ef78308b3f678e93a6"),
  openaiPy: at("openai/openai-python", "311924f"),
  openaiGo: at("openai/openai-go", "e8d398e"),
  stripeGo: at("stripe/stripe-go", "2e403fa"),
  gh: at("cli/cli", "0536d5e"),
  github: at("github/github-mcp-server", "67d4dc4"),
  clig: at("cli-guidelines/cli-guidelines", "697d6a2"),
};
