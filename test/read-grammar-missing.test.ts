import { describe, expect, it, vi } from "vitest";
import { readSnippetModel } from "./helpers/read.js";

// A grammar that cannot be loaded (design 4b.1): its files are skipped with reason grammar-missing and a source
// written only in that language abstains unsupported-language, never a throw and never a call style left unread.
vi.mock("../src/read/frontends/grammars.js", async (original) => {
  const actual = await original<typeof import("../src/read/frontends/grammars.js")>();
  return { ...actual, loadGrammar: async (language: string) => ({ ok: false, language, reason: "grammar-missing", detail: `test: no ${language} grammar` }) };
});

describe("a missing grammar", () => {
  it("skips the files and abstains unsupported-language", async () => {
    const model = await readSnippetModel("python", {
      "client.py": 'import requests\n\ndef get_user():\n    return requests.get("https://api.example.test/user")\n',
      "other.py": 'import requests\n\ndef get_team():\n    return requests.get("https://api.example.test/team")\n',
    });
    expect(model.skipped).toEqual([
      { file: "client.py", bytes: expect.any(Number), reason: "grammar-missing" },
      { file: "other.py", bytes: expect.any(Number), reason: "grammar-missing" },
    ]);
    expect(model.abstain?.code).toBe("unsupported-language");
    expect(model.abstain?.detail).toMatch(/Python, grammar missing \(2 files\)/);
  });
});
