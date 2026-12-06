import { describe, expect, test } from "vitest";
import {
  CLI_BUILTINS,
  GENERATED_ERROR_TYPES,
  GENERATED_PY_RUNTIME_TYPES,
  GENERATED_TS_RUNTIME_TYPES,
  JS_CLIENT_MEMBERS,
  LANGUAGES,
  languageOf,
  PROFILES,
  PY_CLIENT_MEMBERS,
  PY_OPERATION_CONTROL_NAMES,
  PY_TYPE_RESERVED,
  PYDANTIC_MODEL_RESERVED,
  TARGETS,
  TS_OPERATION_CONTROL_NAMES,
  TS_TYPE_RESERVED,
  type NameRole,
} from "../src/client/targets/registry.js";
import { CLI_COMMANDS, RESERVED_FLAGS } from "../src/client/cli-verbs.js";
import { typePascalOf } from "../src/client/names/collisions.js";
import { goExported, kebab, pyMember, snake, tsMember } from "../src/client/names/words.js";
import * as ident from "../src/ident.js";
import * as shared from "../src/legacy-emit/shared.js";
import { SURFACE_NAMES } from "../src/surface/manifest.js";

const WORD_LISTS: readonly (readonly string[])[] = [
  ["list", "items"],
  ["delete"],
  ["class"],
  ["type"],
  ["match"],
  ["import", "jobs"],
  ["2fa", "codes"],
  ["constructor"],
  ["api", "keys"],
  ["get", "url"],
  ["id"],
  ["oauth", "token"],
  ["reply", "thread", "message"],
  [],
];

describe("target registry", () => {
  test("every target has a profile, and the first five are PR 1's surface names", () => {
    expect(TARGETS).toEqual(["ts", "python", "go", "cli", "mcp", "docs"]);
    expect(TARGETS.slice(0, 5)).toEqual(SURFACE_NAMES);
    expect(Object.keys(PROFILES).sort()).toEqual([...TARGETS].sort());
    for (const target of TARGETS) {
      const profile = PROFILES[target];
      expect(profile.id).toBe(target);
      const roles: NameRole[] = ["namespace", "accessor", "method", "pager", "type", "field", "param", "flag", "command", "tool", "anchor", "env", "package"];
      expect(Object.keys(profile.casing).sort()).toEqual(roles.sort());
    }
    expect(PROFILES.mcp.maxLength).toBe(64);
    expect(PROFILES.mcp.joiner).toBe("_");
    expect(PROFILES.cli.joiner).toBe(" ");
  });

  test("spell gives what words.ts gives for the same words", () => {
    for (const list of WORD_LISTS) {
      expect(PROFILES.ts.spell(list, "method")).toBe(tsMember(list));
      expect(PROFILES.ts.spell(list, "accessor")).toBe(tsMember(list));
      expect(PROFILES.python.spell(list, "method")).toBe(pyMember(list));
      expect(PROFILES.python.spell(list, "accessor")).toBe(pyMember(list));
      expect(PROFILES.go.spell(list, "method")).toBe(goExported(list));
      expect(PROFILES.go.spell(list, "type")).toBe(goExported(list));
      expect(PROFILES.cli.spell(list, "command")).toBe(kebab(list));
      expect(PROFILES.docs.spell(list, "anchor")).toBe(kebab(list));
      expect(PROFILES.mcp.spell(list, "tool")).toBe(snake(list));
    }
  });

  test("a role that binds a name escapes what the language reserves, and a member does not", () => {
    expect(PROFILES.ts.spell(["delete"], "method")).toBe("delete");
    expect(PROFILES.ts.spell(["delete"], "param")).toBe("delete_");
    expect(PROFILES.ts.escape("constructor", "method")).toBe("construct");
    expect(PROFILES.python.spell(["class"], "method")).toBe("class_");
    expect(PROFILES.python.spell(["type"], "method")).toBe("type");
    expect(PROFILES.python.escape("import", "package")).toBe("_import");
    expect(PROFILES.python.escape("3d", "package")).toBe("_3d");
    expect(PROFILES.go.spell(["type"], "param")).toBe("typeValue");
    expect(PROFILES.go.spell(["customer", "id"], "param")).toBe("customerID");
    expect(PROFILES.go.spell(["id"], "param")).toBe("id");
    expect(PROFILES.go.spell(["ctx"], "param")).toBe("ctxValue");
    expect(PROFILES.go.spell(["hetzner", "cloud"], "package")).toBe("hetznercloud");
    expect(PROFILES.go.spell(["http"], "package")).toBe("httpapi");
    expect(PROFILES.go.spell(["1password"], "package")).toBe("api1password");
    expect(PROFILES.go.spell([], "package")).toBe("client");
    for (const target of TARGETS) expect(PROFILES[target].spell(["harbor", "api", "key"], "env")).toBe("HARBOR_API_KEY");
  });

  test("every moved constant is still reachable from its old file, as the same object", () => {
    expect(ident.TS_TYPE_RESERVED).toBe(TS_TYPE_RESERVED);
    expect(ident.PY_TYPE_RESERVED).toBe(PY_TYPE_RESERVED);
    // src/cli-kit/model.ts re-exported CLI_BUILTINS and CLI_GLOBAL_FLAGS; it was deleted at stage x1-switch-cut with
    // the legacy CLI, and the registry is their only home (src/client/names/collisions.ts reads them from there).
    expect(shared.JS_CLIENT_MEMBERS).toBe(JS_CLIENT_MEMBERS);
    expect(shared.PY_CLIENT_MEMBERS).toBe(PY_CLIENT_MEMBERS);
    expect(shared.TS_OPERATION_CONTROL_NAMES).toBe(TS_OPERATION_CONTROL_NAMES);
    expect(shared.PY_OPERATION_CONTROL_NAMES).toBe(PY_OPERATION_CONTROL_NAMES);
    expect(shared.PYDANTIC_MODEL_RESERVED).toBe(PYDANTIC_MODEL_RESERVED);
    // The functions that read the private moved sets still see them.
    expect(ident.jsIdent("delete")).toBe("delete_");
  });

  test("the runtime's own type names and the pascal rule have one copy, which src/legacy-emit/shared.ts re-exports", () => {
    // spellTypes and the resource class names read the registry; the legacy emitters read the same arrays.
    expect(shared.GENERATED_ERROR_TYPES).toBe(GENERATED_ERROR_TYPES);
    expect(shared.GENERATED_TS_RUNTIME_TYPES).toBe(GENERATED_TS_RUNTIME_TYPES);
    expect(shared.GENERATED_PY_RUNTIME_TYPES).toBe(GENERATED_PY_RUNTIME_TYPES);
    expect(shared.pascalTypeName).toBe(typePascalOf);
  });

  test("the profiles hold the moved data", () => {
    expect(PROFILES.ts.runtimeNames.client).toBe(JS_CLIENT_MEMBERS);
    expect(PROFILES.python.runtimeNames.params).toBe(PY_OPERATION_CONTROL_NAMES);
    expect(PROFILES.python.runtimeNames.model).toBe(PYDANTIC_MODEL_RESERVED);
    // The contract CLI owns more root commands and flags than the legacy one (src/client/cli-verbs.ts); the
    // legacy builtins stay among them.
    expect(PROFILES.cli.runtimeNames.command).toEqual(new Set(CLI_COMMANDS));
    expect(CLI_BUILTINS.every((name) => PROFILES.cli.runtimeNames.command!.has(name))).toBe(true);
    expect(PROFILES.cli.runtimeNames.params).toBe(RESERVED_FLAGS);
    expect(PROFILES.python.reserved.has("match")).toBe(true);
    expect(PROFILES.go.reserved.has("func")).toBe(true);
  });

  test("capabilities: only TypeScript and Python nest; only they verify webhooks; no target reads a Link header; only the SDKs send raw bodies", () => {
    expect(TARGETS.filter((target) => PROFILES[target].capabilities.nestedResources)).toEqual(["ts", "python"]);
    expect(TARGETS.filter((target) => PROFILES[target].capabilities.webhooks)).toEqual(["ts", "python", "docs"]);
    for (const target of TARGETS) {
      expect(PROFILES[target].capabilities.paging.has("linkHeader")).toBe(false);
      expect(PROFILES[target].capabilities.statusRanges).toBe(false);
    }
    // The native runtimes send a text or bytes body as it is; the legacy CLI, MCP and docs emitters do not.
    expect(TARGETS.filter((target) => PROFILES[target].capabilities.bodies.has("bytes"))).toEqual(["ts", "python", "go"]);
    expect(TARGETS.filter((target) => PROFILES[target].capabilities.bodies.has("text"))).toEqual(["ts", "python", "go"]);
    expect(PROFILES.go.capabilities.paging.has("nextUrl")).toBe(false);
    expect(PROFILES.go.capabilities.responses.has("jsonOrSse")).toBe(false);
  });

  test("languageOf resolves ids, labels and aliases, and nothing else", () => {
    expect(languageOf("typescript")?.id).toBe("ts");
    expect(languageOf("py")?.id).toBe("python");
    expect(languageOf("golang")?.id).toBe("go");
    expect(languageOf("C#")?.id).toBe("csharp");
    expect(languageOf(" Ruby ")?.id).toBe("ruby");
    expect(languageOf("cobol")).toBeUndefined();
    expect(languageOf("")).toBeUndefined();
    expect(LANGUAGES.filter((language) => language.generated).map((language) => language.id)).toEqual(["ts", "python", "go"]);
    const seen = new Set<string>();
    for (const language of LANGUAGES) for (const alias of [language.id, language.label.toLowerCase(), ...language.aliases]) {
      expect(seen.has(alias) && languageOf(alias)?.id !== language.id).toBe(false);
      seen.add(alias);
    }
  });
});
