// Pinned exemplar clones the CLI criteria cite (the commits rubric-cli.md was read from).
import type { ExemplarRef } from "../../core/criterion.js";

const REPOS = {
  gh: { repo: "cli/cli", sha: "0536d5e5288458c696ccbeac0e68d87128300069" },
  stripe: { repo: "stripe/stripe-cli", sha: "78a032ff933e9924ff306123fbe373c1ee885c55" },
  vercel: { repo: "vercel/vercel", sha: "155eacfa16840e68ae54bc50ee72fc8e16733857" },
  flyctl: { repo: "superfly/flyctl", sha: "7ef2867c31f9fd8bb67023c4571179b21c202424" },
  wrangler: { repo: "cloudflare/workers-sdk", sha: "5f05841d4d4a4a67fee5ddc0150309b5ed782069" },
  supabase: { repo: "supabase/cli", sha: "ff05ee97bb4c50a66f2e04ef20675d65e04c1de2" },
  heroku: { repo: "heroku/cli", sha: "02c5acb3613a40da1e63a403dd55508e1ddbf6ab" },
  sentry: { repo: "getsentry/sentry-cli", sha: "7214fdcad61985fc9082ae8c9417ddf89da56428" },
  clig: { repo: "cli-guidelines/cli-guidelines", sha: "697d6a29fc8c93d3981a755c0c7683507ad39c3e" },
} as const;

type Name = keyof typeof REPOS;

function make(name: Name) {
  return (path: string, line?: number, note?: string): ExemplarRef => ({ ...REPOS[name], path, ...(line ? { line } : {}), ...(note ? { note } : {}) });
}

export const ref: Record<Name, (path: string, line?: number, note?: string) => ExemplarRef> = {
  gh: make("gh"),
  stripe: make("stripe"),
  vercel: make("vercel"),
  flyctl: make("flyctl"),
  wrangler: make("wrangler"),
  supabase: make("supabase"),
  heroku: make("heroku"),
  sentry: make("sentry"),
  clig: make("clig"),
};
