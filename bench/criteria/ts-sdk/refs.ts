// Pinned exemplar clones the TypeScript SDK criteria cite (commits of the clones the rubric was read from).
import type { ExemplarRef } from "../../core/criterion.js";

const OPENAI = { repo: "openai/openai-node", sha: "4517ca801b79a93ccc17826b0b63ba2313355307" };
const ANTHROPIC = { repo: "anthropics/anthropic-sdk-typescript", sha: "ba65b4b6308918b6473aaef39bd1f132865f6f0f" };
const STRIPE = { repo: "stripe/stripe-node", sha: "6237106099542b8e0a3b52ef78308b3f678e93a6" };

export const ref = {
  openai: (path: string, line?: number, note?: string): ExemplarRef => ({ ...OPENAI, path, ...(line ? { line } : {}), ...(note ? { note } : {}) }),
  anthropic: (path: string, line?: number, note?: string): ExemplarRef => ({ ...ANTHROPIC, path, ...(line ? { line } : {}), ...(note ? { note } : {}) }),
  stripe: (path: string, line?: number, note?: string): ExemplarRef => ({ ...STRIPE, path, ...(line ? { line } : {}), ...(note ? { note } : {}) }),
};
