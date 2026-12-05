/**
 * Test kits over the product's entry points. A test loads a spec with specView (legacyApi, the call every command
 * makes) and generates with viewKit (generateKit, then kitFiles). kitInputs is the one place where the options a
 * test passes become GenerationInputs: it starts from viewInputs, the in-memory inputs of check, audit and the other
 * harnesses, and replaces one field for each option the test set. Nothing here reads or writes a file.
 *
 * Two settings differ from `lockstep generate`, on purpose, because the tests were written against them: the
 * planner keeps the names every kit shipped before the client model (generationClientConfig: flat names unless
 * `naming.names` nests, owner hints off), and lowering is strict (a keyword the graph carries and the lowerer left
 * unread throws instead of writing `lockstep.keywordNotConsumed`). test/kit-nested.test.ts and
 * test/kit-generate.test.ts cover the product defaults through resolveInputs.
 */
import { generationClientConfig, type GenerationSettings } from "../../src/client/plan.js";
import { versionOf } from "../../src/client/identity.js";
import { generatorIdentity } from "../../src/generator-identity.js";
import { graphOfView, legacyApi, type LegacyApiOptions } from "../../src/graph/legacy.js";
import type { ApiGraph } from "../../src/graph/types.js";
import type { ApiIR } from "../../src/ir.js";
import { generateKit, kitFiles } from "../../src/kit/generate.js";
import { readHeldLock, viewInputs, type GenerationInputs } from "../../src/kit/inputs.js";
import { resolveStyle } from "../../src/kit/options.js";
import { releaseOfTexts } from "../../src/kit/release.js";
import { contentDigest } from "../../src/source/document.js";
import type { LedgerRow } from "../../src/client/ledger.js";
import type { LockfileV1 } from "../../src/lock/v1-types.js";
import type { LockV2 } from "../../src/lock/v2.js";

/** legacyApi's options a test may set; the text is an argument and lowering is always strict. */
export type SpecViewOptions = Omit<LegacyApiOptions, "text" | "strictKeywords">;

/** The legacy view of a spec text as every command loads it (legacyApi), with strict lowering. */
export function specView(input: string, text: string, options: SpecViewOptions = {}): ApiIR {
  return legacyApi(input, { ...options, text, strictKeywords: true });
}

/**
 * What a test generates with. The planner settings (naming, tokenEnv, publish, mcpMode, mcpServer.serverName,
 * client) go to generationClientConfig as they are; each other field replaces the GenerationInputs field kitInputs
 * names for it.
 */
export interface TestKitOptions extends GenerationSettings {
  /** options.sanitizeIds. Default true, as generate's. */
  readonly sanitizeIds?: boolean;
  /** options.pythonLie. */
  readonly pythonLie?: boolean;
  /** options.pythonFloor. Default the product's floor. */
  readonly pythonFloor?: string;
  /** options.style, through resolveStyle. */
  readonly style?: Parameters<typeof resolveStyle>[0];
  /** options.mcpServer: the project's `mcp:` block. */
  readonly mcpServer?: NonNullable<GenerationInputs["options"]["mcpServer"]>;
  /** options.registries. Default: what `publish` declares. */
  readonly registries?: GenerationInputs["options"]["registries"];
  /** spec.text: the spec the kit stores and reads examples from. Default none. */
  readonly specText?: string;
  /** The kit's lock, read by readHeldLock (a format 1 lock is migrated in memory, its notes dropped). */
  readonly lockfile?: LockV2 | LockfileV1;
  /** previousSpec, and its view for generateKit: CHANGELOG.md gets a diff entry and MIGRATION.md a guide. */
  readonly previous?: { readonly api: ApiIR; readonly specText?: string; readonly version?: string };
  /** The kit's CHANGELOG.md, read by releaseOfTexts into the release state below the new entry. */
  readonly changelogHistory?: string;
  /** pins.lockstepAction and the generator identity: the action pin a kit's ci/lockstep.yml holds. */
  readonly lockstepAction?: string;
}

/**
 * The one mapping from a test's options to GenerationInputs. viewInputs gives every field a product harness
 * generates a view with (no project, no kit folder, the runtime packs); each option replaces its field here.
 * `graph` is the graph behind `view`, read only when a format 1 lock is migrated.
 */
export function kitInputs(view: ApiIR, options: TestKitOptions = {}, graph: ApiGraph = graphOfView(view)): GenerationInputs {
  const base = viewInputs({ sanitizeIds: options.sanitizeIds !== false, pythonLie: Boolean(options.pythonLie) });
  const { client, lock } = readHeldLock(generationClientConfig(options), options.lockfile, () => graph);
  const { previous, publish, mcpServer } = options;
  const text = options.specText ?? "";
  const errorNames = options.naming?.errors;
  const { spec, ...rest } = base;
  return {
    spec: { ...spec, text, digest: contentDigest(text) },
    ...(previous ? { previousSpec: { input: "previous", text: previous.specText ?? "", ...(previous.version ? { version: previous.version } : {}) } } : {}),
    ...rest,
    client,
    lock,
    release: releaseOfTexts(
      options.changelogHistory !== undefined ? { changelog: options.changelogHistory } : {},
      undefined,
      versionOf(view.version, publish?.version),
    ).state,
    pins: options.lockstepAction ? { lockstepAction: options.lockstepAction } : {},
    options: {
      ...rest.options,
      pythonFloor: options.pythonFloor ?? rest.options.pythonFloor,
      style: resolveStyle(options.style),
      ...(mcpServer ? { mcpServer } : {}),
      registries: options.registries ?? { npm: Boolean(publish?.npm?.name), pypi: Boolean(publish?.pypi?.distribution) },
      ...(errorNames && Object.keys(errorNames).length ? { errorNames: { ...errorNames } } : {}),
    },
    generator: generatorIdentity(options.lockstepAction),
  };
}

/** A kit generated in memory: its files, and what generate would print and record beside them. */
export interface ViewKit {
  readonly files: Record<string, string>;
  readonly notices: readonly string[];
  readonly ledger: readonly LedgerRow[];
}

/**
 * The kit of a view, in memory: generateKit over the graph behind the view (a hand-built or edited IR is
 * up-converted by graphOfView) and kitInputs, the files by kitFiles. Nothing is read or written.
 */
export function viewKit(view: ApiIR, options: TestKitOptions = {}): ViewKit {
  const graph = graphOfView(view);
  const kit = generateKit(graph, kitInputs(view, options, graph), {
    view,
    ...(options.previous ? { previous: options.previous.api } : {}),
  });
  const files = kitFiles(kit);
  return { files, notices: kit.notices, ledger: kit.ledger };
}
