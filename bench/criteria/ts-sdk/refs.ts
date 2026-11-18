// Pinned exemplar clones the TypeScript SDK criteria cite (commits of the clones the rubric was read from).
import type { ExemplarRef } from "../../core/criterion.js";

const OPENAI = { repo: "openai/openai-node", sha: "4517ca801b79a93ccc17826b0b63ba2313355307" };
const ANTHROPIC = { repo: "anthropics/anthropic-sdk-typescript", sha: "ba65b4b6308918b6473aaef39bd1f132865f6f0f" };
const STRIPE = { repo: "stripe/stripe-node", sha: "6237106099542b8e0a3b52ef78308b3f678e93a6" };
const MORE = {
  smithy: { repo: "smithy-lang/smithy-typescript", sha: "4263ea658cd3b44820246fd6ad7d6769a3c50db4" },
  vercelSdk: { repo: "vercel/sdk", sha: "35df178c629776dfd204660b562c983c6969ccc9" },
  vercelAi: { repo: "vercel/ai", sha: "3bea041f28e65f371e640d2c70c302776a46387f" },
  sentry: { repo: "getsentry/sentry-docs", sha: "b48de0b97c04db71c41ca619c380ff233f31f401" },
  aws: { repo: "aws/aws-sdk-js-v3", sha: "38038e7f8c9b4d9004b5e184537e2974ae081ab6" },
  azure: { repo: "Azure/azure-sdk", sha: "86e9d88142931350134e913c9f1efcac84a3cb53" },
  aip: { repo: "aip-dev/google.aip.dev", sha: "2ccc61a4e09882bdd63aea1a42dceebc37bf3bd5" },
  octokitPaginate: { repo: "octokit/plugin-paginate-rest.js", sha: "6c2cd8f21dca5acf34c9dfd5a4971e524a3061b0" },
  octokitError: { repo: "octokit/request-error.js", sha: "7302ac8a07cbcdd85d004e7e195f03da62550d23" },
} as const;

function make(pin: { repo: string; sha: string }) {
  return (path: string, line?: number, note?: string): ExemplarRef => ({ ...pin, path, ...(line ? { line } : {}), ...(note ? { note } : {}) });
}

export const ref = {
  openai: (path: string, line?: number, note?: string): ExemplarRef => ({ ...OPENAI, path, ...(line ? { line } : {}), ...(note ? { note } : {}) }),
  anthropic: (path: string, line?: number, note?: string): ExemplarRef => ({ ...ANTHROPIC, path, ...(line ? { line } : {}), ...(note ? { note } : {}) }),
  stripe: (path: string, line?: number, note?: string): ExemplarRef => ({ ...STRIPE, path, ...(line ? { line } : {}), ...(note ? { note } : {}) }),
  smithy: make(MORE.smithy),
  vercelSdk: make(MORE.vercelSdk),
  vercelAi: make(MORE.vercelAi),
  sentry: make(MORE.sentry),
  aws: make(MORE.aws),
  azure: make(MORE.azure),
  aip: make(MORE.aip),
  octokitPaginate: make(MORE.octokitPaginate),
  octokitError: make(MORE.octokitError),
};
