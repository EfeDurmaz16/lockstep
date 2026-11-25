/**
 * What every file of the native Go pack shares (design-pr6 1.3, 4.6, 5.11): the
 * writer bound to the kit's module path, the symbols of the vendored runtime
 * and of the standard library, and the one package scope every root-package
 * declaration goes through.
 *
 * A kit's Go tree is one package at go/ (the client, the options, the models,
 * the services, the tests) plus the vendored runtime at go/internal/runtime.
 * A Go Sym's module is its declaring file; its directory is the package, so
 * every root-package symbol renders bare and a runtime symbol renders as
 * `runtime.X` with the import computed from the symbols used.
 *
 * Pure.
 */
import { goWriterFor } from "../../codegen/writers/go.js";
import type { LanguageWriter } from "../../codegen/file.js";
import { CodegenCollision, Scope } from "../../codegen/scope.js";
import { external, sym, type Sym } from "../../codegen/sym.js";
import type { EmitContext } from "../pack.js";

/** The kit-relative directory of the Go module. */
export const GO_ROOT = "go";
/** Where the runtime is vendored, relative to the kit root. */
export const GO_RUNTIME_DIR = "go/internal/runtime";
/** Where the OpenTelemetry bridge module is vendored when sdk.otel is on. */
export const GO_OTEL_DIR = "go/otel";
/** The oldest Go the kit supports: range-over-func (1.23), omitzero and generic type aliases (1.24). */
export const GO_FLOOR = "1.24";

/** A Sym of a root-package file, `go/<file>` without the extension. */
export function rootModule(file: string): string {
  return `${GO_ROOT}/${file}`;
}

/** A Sym the vendored runtime declares. Its file does not matter: the directory is the package. */
export function rt(name: string, kind: Sym["kind"] = "both"): Sym {
  return sym(`${GO_RUNTIME_DIR}/runtime`, name, kind);
}

/** The standard library symbols the generated files use. */
export const STD = Object.freeze({
  context: external("context", "Context", "type"),
  background: external("context", "Background", "value"),
  seq2: external("iter", "Seq2", "type"),
  reader: external("io", "Reader", "type"),
  readCloser: external("io", "ReadCloser", "type"),
  rawMessage: external("encoding/json", "RawMessage", "type"),
  marshal: external("encoding/json", "Marshal", "value"),
  response: external("net/http", "Response", "type"),
  header: external("net/http", "Header", "type"),
  duration: external("time", "Duration", "type"),
  slogLogger: external("log/slog", "Logger", "type"),
  testingT: external("testing", "T", "type"),
  stringsReader: external("strings", "NewReader", "value"),
  parseQuery: external("net/url", "ParseQuery", "value"),
});

/**
 * Names the root package declares that are not model types. A model type that takes one of them makes the
 * pack skip the re-export alias of that name (generated code then names the runtime type directly); see
 * ROOT_ALIASES in client.ts.
 */
export const ROOT_FIXED_NAMES: readonly string[] = Object.freeze(["Client", "NewClient", "Version", "APIVersion"]);

const GOOS = "aix|android|darwin|dragonfly|freebsd|hurd|illumos|ios|js|linux|nacl|netbsd|openbsd|plan9|solaris|wasip1|windows|zos";
const GOARCH = "386|amd64|amd64p32|arm|arm64|arm64be|armbe|loong64|mips|mipsle|mips64|mips64le|mips64p32|mips64p32le|ppc|ppc64|ppc64le|riscv|riscv64|s390|s390x|sparc|sparc64|wasm";
const BUILD_CONSTRAINT = new RegExp(`_(?:${GOOS}|${GOARCH}|test)$`);

/**
 * A file stem the go tool reads as written: a name ending in `_<GOOS>`, `_<GOARCH>` or `_test` is a build
 * constraint ("maintenance_windows.go" builds on Windows only), so such a stem takes `_api`.
 */
export function goFileStem(stem: string): string {
  return BUILD_CONSTRAINT.test(stem) ? `${stem}_api` : stem;
}

/** The one scope of the root package: a second declaration of a name throws CodegenCollision, nothing is renamed. */
export class PackageScope {
  private readonly scope: Scope;
  private readonly taken = new Set<string>();

  constructor(label: string) {
    this.scope = new Scope(label);
  }

  has(name: string): boolean {
    return this.taken.has(name);
  }

  /** Declares a name the model decided. Throws on a collision. */
  declare(name: string, module: string, kind: Sym["kind"], origin: string): Sym {
    const symbol = this.scope.declare(name, module, kind, origin);
    this.taken.add(name);
    return symbol;
  }

  /**
   * Declares a name the emitter derives from data (an enum constant, a union accessor's constructor): the
   * first free one of `base`, `base2`, `base3`. Only derived names take a counter; model names never do.
   */
  derive(base: string, module: string, kind: Sym["kind"], origin: string): Sym {
    let name = base;
    for (let n = 2; this.taken.has(name); n += 1) name = `${base}${n}`;
    return this.declare(name, module, kind, origin);
  }

  /** Declares the name when it is free; returns undefined when it is taken. */
  tryDeclare(name: string, module: string, kind: Sym["kind"], origin: string): Sym | undefined {
    if (this.taken.has(name)) return undefined;
    try {
      return this.declare(name, module, kind, origin);
    } catch (error) {
      if (error instanceof CodegenCollision) return undefined;
      throw error;
    }
  }
}

/** The pack's per-kit state, built once per emit. */
export interface GoKit {
  readonly ctx: EmitContext;
  readonly writer: LanguageWriter;
  /** The root package name (identity.packages.goPackage). */
  readonly pkg: string;
  /** go.mod `module`. */
  readonly modulePath: string;
  readonly scope: PackageScope;
  /** True when the kit carries the emitted tests and the vendored testing server (sdk.tests, default true). */
  readonly tests: boolean;
  /** True when the OpenTelemetry bridge module is vendored (sdk.otel, default false). */
  readonly otel: boolean;
}

export function goKitOf(ctx: EmitContext): GoKit {
  const identity = ctx.model.identity;
  const pkg = identity.packages.goPackage;
  const modulePath = identity.packages.goModule;
  const sdk = ctx.inputs.client.sdk ?? {};
  return {
    ctx,
    writer: goWriterFor({ modulePath, root: GO_ROOT, packageNames: { [GO_ROOT]: pkg } }),
    pkg,
    modulePath,
    scope: new PackageScope(`Go package ${pkg}`),
    tests: sdk.tests !== false,
    otel: sdk.otel === true,
  };
}
