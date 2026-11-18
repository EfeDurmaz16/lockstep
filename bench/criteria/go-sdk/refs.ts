// Pinned exemplar clones the Go SDK criteria cite (the commits rubric-go-sdk.md was read from).
import type { ExemplarRef } from "../../core/criterion.js";

const REPOS = {
  stripe: { repo: "stripe/stripe-go", sha: "2e403fa4d00bc29a5c5cde2bff36415d8327fb84" },
  openai: { repo: "openai/openai-go", sha: "e8d398e4930fd92999e4571d54e99a93bb9b1b29" },
  anthropic: { repo: "anthropics/anthropic-sdk-go", sha: "f4c1c79a5c2ad24be646a913aa0ea92e70e20b17" },
  github: { repo: "google/go-github", sha: "5d83c3d8ab187b767858ea0c407b3c631aa6e88c" },
  aws: { repo: "aws/aws-sdk-go-v2", sha: "b9c0f37a836fe8d51c780851eef64df963121590" },
  azure: { repo: "Azure/azure-sdk-for-go", sha: "f13e3dbeabff9d1c39972eed38425d97a80c0554" },
  google: { repo: "googleapis/google-cloud-go", sha: "bdd0e43644e4e0088cf9f60829aefdb582c87b10" },
} as const;

type Name = keyof typeof REPOS;

function make(name: Name) {
  return (path: string, line?: number, note?: string): ExemplarRef => ({ ...REPOS[name], path, ...(line ? { line } : {}), ...(note ? { note } : {}) });
}

export const ref: Record<Name, (path: string, line?: number, note?: string) => ExemplarRef> = {
  stripe: make("stripe"),
  openai: make("openai"),
  anthropic: make("anthropic"),
  github: make("github"),
  aws: make("aws"),
  azure: make("azure"),
  google: make("google"),
};
