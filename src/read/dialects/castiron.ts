// Castiron, OpenAI's build of the Stainless generator (.castiron.stats.yml): the Go services build
// requestconfig.FormatPath("x/%s", id) and send it with the verb constant in the same function. Its
// TypeScript and Python output use the Stainless idioms, so the pack carries those rules too.
import { stainlessGo, stainlessPython, stainlessTs } from "./stainless.js";
import type { DialectPack } from "./types.js";

export const castiron: DialectPack = {
  id: "castiron",
  // Castiron writes no generator version into the SDK.
  testedVersions: [],
  rules: [stainlessGo, stainlessTs, stainlessPython],
  fixtures: [
    { repo: "openai/openai-go", sha: "30e06c74cd98e828c895bb1731f0b85180da677d", language: "go", expectRequests: 396, minAnswerKeyRecall: 1 },
    { repo: "openai/openai-node", sha: "015ddc917420df528d19866c135634cd7e5f8e3a", language: "ts", expectRequests: 388, minAnswerKeyRecall: 0.99 },
    { repo: "openai/openai-python", sha: "f56a67f1f0c844135261ece304a90d2ec2571d4b", language: "python", expectRequests: 780, minAnswerKeyRecall: 1 },
  ],
};
