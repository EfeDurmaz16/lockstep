// Pinned exemplar clones the Python SDK criteria cite (commits of the clones the rubric was read from).
import type { ExemplarRef } from "../../core/criterion.js";

const PINS = {
  openai: { repo: "openai/openai-python", sha: "311924f055110122991cc23b988a1836793551a1" },
  anthropic: { repo: "anthropics/anthropic-sdk-python", sha: "3fa305d99c4a1b8017bce15b1f1378a5871ca057" },
  stripe: { repo: "stripe/stripe-python", sha: "11ff99cbecb2eba530f23eee2fac65bd52144eb5" },
  botocore: { repo: "boto/botocore", sha: "cebeeb1278809810437e2d97f306cfe18c5ba9d1" },
  gcloud: { repo: "googleapis/google-cloud-python", sha: "c6af78de2507be088fe9e6e93b017d6375425cf1" },
  httpx: { repo: "encode/httpx", sha: "7cff5f79bc78649bbcd3fd9aa7a74c86e0f63016" },
  azureGuide: { repo: "Azure/azure-sdk", sha: "86e9d88142931350134e913c9f1efcac84a3cb53" },
  azurePython: { repo: "Azure/azure-sdk-for-python", sha: "efa357c0efa228801e3f43a1c7126e1400b13200" },
} as const;

function make(pin: { repo: string; sha: string }) {
  return (path: string, line?: number, note?: string): ExemplarRef => ({ ...pin, path, ...(line ? { line } : {}), ...(note ? { note } : {}) });
}

export const ref = {
  openai: make(PINS.openai),
  anthropic: make(PINS.anthropic),
  stripe: make(PINS.stripe),
  botocore: make(PINS.botocore),
  gcloud: make(PINS.gcloud),
  httpx: make(PINS.httpx),
  azureGuide: make(PINS.azureGuide),
  azurePython: make(PINS.azurePython),
};
