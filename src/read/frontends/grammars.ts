// The pinned tree-sitter grammars, loaded in process from their WebAssembly files: the runtime
// (web-tree-sitter, an installed dependency) and one grammar file per language. The grammar files are
// copied byte for byte from their npm packages into vendor/tree-sitter (with each package's license)
// and ship inside Lockstep's own package: the grammar packages run a native build at install, which
// pnpm 11 refuses in a consumer's project, and the reader only ever needed their .wasm file. Each
// file's sha256 is checked against the value pinned here before it is loaded, so a changed file is
// refused, not run. A grammar that is missing, changed or of an ABI the runtime refuses is a typed
// result, never a throw: the files of that language are listed as skipped (grammar-missing) and the
// language abstains unsupported-language. Python and Go are pinned since landing A; Java, PHP (the
// full grammar that reads `<?php` files, not php_only), Ruby and C# since landing B. To update a
// grammar: install the new package version in a scratch folder, copy its .wasm and LICENSE into
// vendor/tree-sitter, and change the row's version and sha256.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Language, Parser } from "web-tree-sitter";
import { languageInfo, type LanguageId } from "../../lang.js";
import { packageRoot } from "../../package-root.js";
import type { SourceFile } from "../files.js";
import type { SkippedFile } from "../model.js";

export interface WasmPin {
  /** npm package the file comes from, exact version: installed (the runtime) or copied into vendor/tree-sitter. */
  package: string;
  version: string;
  /** File inside the package, or inside vendor/tree-sitter when vendored. */
  file: string;
  sha256: string;
  /** The file ships in Lockstep's own package under vendor/tree-sitter instead of an installed package. */
  vendored?: boolean;
}

/** The runtime every grammar runs on. */
export const RUNTIME_PIN: WasmPin = { package: "web-tree-sitter", version: "0.27.2", file: "web-tree-sitter.wasm", sha256: "488beeff7adb7fd7e21e97cc29a43dc6d031977755eda892d6d96c7f456cfdec" };

/** One grammar per language the tree-sitter frontend reads. A language with no row has no grammar yet. */
export const GRAMMAR_PINS: Readonly<Partial<Record<LanguageId, WasmPin>>> = {
  python: { package: "tree-sitter-python", version: "0.25.0", file: "tree-sitter-python.wasm", sha256: "16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47", vendored: true },
  go: { package: "tree-sitter-go", version: "0.25.0", file: "tree-sitter-go.wasm", sha256: "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7", vendored: true },
  java: { package: "tree-sitter-java", version: "0.23.5", file: "tree-sitter-java.wasm", sha256: "4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4", vendored: true },
  php: { package: "tree-sitter-php", version: "0.24.2", file: "tree-sitter-php.wasm", sha256: "d4df6a6ff08c87c3ec4f9cbb785fe09998a0cb570e03f57d7b19b3acfb146aa7", vendored: true },
  ruby: { package: "tree-sitter-ruby", version: "0.23.1", file: "tree-sitter-ruby.wasm", sha256: "09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4", vendored: true },
  csharp: { package: "tree-sitter-c-sharp", version: "0.24.0", file: "tree-sitter-c_sharp.wasm", sha256: "e137386fcdfc2562a058f8048c76ab77b0663a318cb62d8026cd4d2e94944231", vendored: true },
};

/** The folder the vendored grammar files ship in, at the package root (listed in package.json files). */
export const VENDOR_DIR = join(packageRoot(), "vendor", "tree-sitter");

export type GrammarResult =
  | { ok: true; language: LanguageId; grammar: Language; parser: Parser }
  | { ok: false; language: LanguageId; reason: "grammar-missing"; detail: string };

type Runtime = typeof import("web-tree-sitter");

const require = createRequire(import.meta.url);
let runtime: Promise<{ ok: true; module: Runtime } | { ok: false; detail: string }> | undefined;
const grammars = new Map<string, Promise<GrammarResult>>();

/** The installed folder of a package, by Node's own module search paths (its exports may hide package.json). */
function packageDir(name: string): string | undefined {
  for (const base of require.resolve.paths(name) ?? []) {
    const dir = join(base, name);
    if (existsSync(join(dir, "package.json"))) return dir;
  }
  return undefined;
}

/** The pinned file's bytes, or why they cannot be used. */
function pinnedBytes(pin: WasmPin): { ok: true; bytes: Uint8Array } | { ok: false; detail: string } {
  const dir = pin.vendored ? VENDOR_DIR : packageDir(pin.package);
  if (!dir) return { ok: false, detail: `${pin.package}@${pin.version} is not installed` };
  const path = join(dir, pin.file);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return { ok: false, detail: pin.vendored ? `${pin.file} (${pin.package}@${pin.version}) is not in ${VENDOR_DIR}` : `${pin.package}@${pin.version} has no ${pin.file}` };
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== pin.sha256) return { ok: false, detail: `${pin.package}/${pin.file} has sha256 ${digest.slice(0, 12)}, not the pinned ${pin.sha256.slice(0, 12)}` };
  return { ok: true, bytes: new Uint8Array(bytes) };
}

function loadRuntime(): Promise<{ ok: true; module: Runtime } | { ok: false; detail: string }> {
  runtime ??= (async () => {
    const wasm = pinnedBytes(RUNTIME_PIN);
    if (!wasm.ok) return wasm;
    try {
      const module = (await import("web-tree-sitter")) as Runtime;
      // The runtime is handed the checked bytes; it never locates or fetches its own file.
      await module.Parser.init({ wasmBinary: wasm.bytes } as never);
      return { ok: true as const, module };
    } catch (error) {
      return { ok: false as const, detail: `web-tree-sitter could not start: ${error instanceof Error ? error.message : String(error)}` };
    }
  })();
  return runtime;
}

/**
 * The parser for one language, on its pinned grammar. `pins` is the pin table to use (tests pass a
 * changed one). Never throws: a missing, changed or incompatible grammar answers grammar-missing.
 */
export function loadGrammar(language: LanguageId, pins: Readonly<Partial<Record<LanguageId, WasmPin>>> = GRAMMAR_PINS): Promise<GrammarResult> {
  const pin = pins[language];
  const key = pin ? `${language}|${pin.package}|${pin.file}|${pin.sha256}` : language;
  const cached = grammars.get(key);
  if (cached) return cached;
  const result = (async (): Promise<GrammarResult> => {
    const missing = (detail: string): GrammarResult => ({ ok: false, language, reason: "grammar-missing", detail });
    if (!pin) return missing(`no tree-sitter grammar is pinned for ${languageInfo(language).name}`);
    const loaded = await loadRuntime();
    if (!loaded.ok) return missing(loaded.detail);
    const wasm = pinnedBytes(pin);
    if (!wasm.ok) return missing(wasm.detail);
    try {
      const grammar = await loaded.module.Language.load(wasm.bytes);
      const parser = new loaded.module.Parser();
      parser.setLanguage(grammar);
      return { ok: true, language, grammar, parser };
    } catch (error) {
      return missing(`${pin.package}@${pin.version} could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
  grammars.set(key, result);
  return result;
}

/** The files of a language whose grammar is missing, as skipped files: listed, never read, never dropped in silence. */
export function grammarSkipped(files: readonly SourceFile[], result: GrammarResult): SkippedFile[] {
  if (result.ok) return [];
  return files.filter((file) => file.language === result.language).map((file) => ({ file: file.rel, bytes: file.bytes, reason: "grammar-missing" as const }));
}
