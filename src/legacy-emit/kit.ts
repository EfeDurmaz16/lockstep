/**
 * The legacy emitters as the emitter groups generateKit renders (design-pr3
 * 4.18, M2.3): what the legacy generateSurfaces did in one function, cut into groups that
 * each render when first reached (cut C5: lazy per group, not per file). The
 * groups come in the kit's fixed order: the source copy, the graph, the lock,
 * the TypeScript, Python and Go SDKs, the CLI, the MCP server, the packages,
 * the docs, the surface manifests, the release files and the project file,
 * the compiled CLI and MCP modules, and the release and artifact manifests
 * last. bind() runs once every emitter
 * group has rendered, before the manifests.
 *
 * The CLI, MCP and docs groups come from the surface registry (src/surfaces/registry.ts): the legacy emitters
 * below, today's bytes, unless the switch files or the generation's overrides pick a surface's contract
 * renderer. With a contract CLI or MCP renderer an agent group (the kit runtime and the kit table) renders
 * before them, and the CLI and MCP modules are no longer compiled into the package.
 *
 * Pure: every input is in the KitBuild. It reads no file and no environment.
 * It imports src/legacy-emit/plan.ts for types only.
 */
import { collectGarbage } from "../memory.js";
import { generateAdapterPy, generateAdapterTs } from "../adapter.js";
import { parsePythonFloor, pythonRequires } from "../python-floor.js";
import { parseLockstepActionPin, renderReleaseWorkflow } from "../ci-workflow.js";
import type { GeneratorIdentity } from "../generator-identity.js";
import { renderCanonicalNpmScript } from "../canonical-npm.js";
import { packageArtifactFiles, startTypeScriptArtifacts, packageNamesOf, type PackageArtifactOptions, type PackageArtifactSources } from "../package-artifacts.js";
import { buildMcpServerPlan, generateMcpDoc, generateMcpServer, generateMcpServerBin, mcpServerBinName, type McpServerPlan } from "../mcp-server.js";
import { renderArtifactManifest, renderReleaseManifest } from "../release-artifacts.js";
import { viewExampleHints } from "../graph/legacy.js";
import { graphLines, GRAPH_FILE } from "../graph/serialize.js";
import type { ApiGraph } from "../graph/types.js";
import { contentDigest, filesDigest } from "../source/document.js";
import type { ApiIR } from "../ir.js";
import type { PublishConfig } from "../project.js";
import { formatLock, LOCKFILE_NAME, type LockV2 } from "../lock/v2.js";
import { bind, type EmittedSymbols } from "../client/bind.js";
import { surfaceContractOf, surfaceManifestOf, SURFACE_CONTRACT_FILE, type SurfaceContractSections } from "../client/manifest.js";
import { SURFACE_MANIFEST_V2_FILE } from "../surface/manifest.js";
import type { McpMode } from "../kit/options.js";
import type { ReleaseState } from "../kit/release.js";
import { authOf, declaredRegistries, kitSourceName } from "./shared.js";
import { generateCli } from "./cli.js";
import { generateMcp, mcpServerAuthSchemes, mcpOperationSeeds, generateClassicMcp } from "./mcp-code.js";
import { generateQuickstarts, kitDocFiles, kitReleaseNoteFiles, type PreviousKit } from "./docs.js";
import { buildCatalog } from "../examples/catalog.js";
import { capturingPacks, exampleDeps, exampleSet, packPrograms, type PackPrograms } from "../examples/render.js";
import type { ExampleCatalog } from "../examples/types.js";
import { generateWebhooksTs, generateWebhooksPy, generateWebhooksPyRoot } from "./webhook-events.js";
import { adapterAuthView, type LegacyNames } from "./adapter.js";
import type { GenerateOptions } from "./plan.js";
import type { GraphIndex } from "../graph/types.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { sdkGroups, type SdkGroupRun } from "../emit/registry.js";
import type { SdkTarget } from "../emit/contract.js";
import { formatStats, kitStats, STATS_FILE } from "../emit/stats.js";
import { formatRuntimeStamp, RUNTIME_STAMP_FILE } from "../emit/vendor.js";
import { buildKitTable } from "../kit-table/build.js";
import { tableKitFiles } from "../kit-table/write.js";
import type { KitTable } from "../kit-runtime/core/row.js";
import { LAYOUT } from "../surfaces/layout.js";
import { installPlan } from "../surfaces/mcp/install.js";
import { needsAgentFiles, selectRenderers, SURFACES, type SurfaceContext, type SurfaceId, type SurfaceRenderer } from "../surfaces/registry.js";

/** Everything one kit is rendered from. Built by generateKit (src/kit/generate.ts) from the generation inputs. */
export interface KitBuild {
  /** The legacy view the emitters read. */
  readonly view: ApiIR;
  /** The graph the view was built from (written as graph.ndjson). */
  readonly graph: ApiGraph;
  /** The model planned once for this generation and every lookup table the emitters read. */
  readonly planned: LegacyNames;
  /** The lock this generation writes. */
  readonly lock: LockV2;
  /** The emitters' settings. `specText` absent: the kit holds no source copy and no project file. */
  readonly options: GenerateOptions;
  readonly mcpMode: McpMode;
  /** The kit's release state: CHANGELOG.md is rendered from it (src/kit/release.ts). */
  readonly release: ReleaseState;
  /** `--previous`: the spec the kit was generated from before, for the changelog entry and MIGRATION.md. */
  readonly previous?: PreviousKit;
  /** The kit-root lockstep.yaml is part of the output (the kit dir has none). */
  readonly writeProjectFile: boolean;
  /** The kit dir's own lockstep.yaml: kept as it is, its bytes bound by the manifests. */
  readonly projectFileText?: string;
  readonly generator: GeneratorIdentity;
  /** The index of `graph`, built once by generateKit; the native SDK packs read it. */
  readonly index: GraphIndex;
  /** The generation inputs: the native SDK packs read the runtime packs and the `sdk:` settings from them. */
  readonly inputs: GenerationInputs;
}

/** One emitter group: its files, rendered on the first call and kept. */
export interface KitGroup {
  readonly name: string;
  files(): Readonly<Record<string, string>>;
  /** Paths of files() that are the user's once they exist: written only when absent, not in the artifact manifest. */
  userOwned?(): readonly string[];
}

export interface KitGroups {
  readonly groups: readonly KitGroup[];
  /** The operator notices of this generation (the MCP server plan's). Renders the MCP group when first read. */
  notices(): readonly string[];
}

/** Round trips the declared scheme so a regenerate from the kit keeps the verifier. */
function kitWebhooksBlock(api: ApiIR): string {
  const signature = api.webhooks?.signature;
  if (!signature) return "";
  const rows = [
    `    algorithm: ${signature.algorithm}`,
    `    header: ${JSON.stringify(signature.header)}`,
    `    timestampHeader: ${JSON.stringify(signature.timestampHeader)}`,
    ...(signature.prefix ? [`    prefix: ${JSON.stringify(signature.prefix)}`] : []),
    `    signedPayload: ${JSON.stringify(signature.signedPayload)}`,
    `    toleranceSeconds: ${signature.toleranceSeconds}`,
    `    secretEnv: ${signature.secretEnv}`,
  ];
  return `
# Inbound deliveries. The secret comes from the environment named below.
webhooks:
  signature:
${rows.join("\n")}
`;
}

/** The declared registry names only: a name the release manifest fills in for a regeneration is not a declaration. */
function declaredPublish(options: GenerateOptions | undefined): PublishConfig | undefined {
  const registries = declaredRegistries(options);
  const publish = options?.publish;
  return {
    ...(registries.npm && publish?.npm?.name ? { npm: { name: publish.npm.name } } : {}),
    ...(registries.pypi && publish?.pypi?.distribution ? { pypi: { distribution: publish.pypi.distribution } } : {}),
  };
}

/** The registry names a project declared, so the kit's own lockstep.yaml keeps them and a regeneration reads them back. */
function kitPublishBlock(publish: PublishConfig | undefined): string {
  const npm = publish?.npm?.name;
  const pypi = publish?.pypi?.distribution;
  if (!npm && !pypi) return "";
  return [
    "publish:",
    ...(npm ? ["  npm:", `    name: ${JSON.stringify(npm)}`] : []),
    ...(pypi ? ["  pypi:", `    distribution: ${JSON.stringify(pypi)}`] : []),
    "",
  ].join("\n");
}

function generateKitProject(api: ApiIR, floor: string, mode: McpMode, credentialEnv: string, publish?: PublishConfig): string {
  const auth = authOf(api).kind !== "none";
  const sourceName = kitSourceName(api);
  return `# ${api.name} kit. You own this folder.
${auth ? "# Token comes from the environment named in api.tokenEnv. Do not commit it.\n" : ""}

name: ${JSON.stringify(api.name)}

api:
  spec: ./${sourceName}
${auth ? `  tokenEnv: ${credentialEnv}\n` : ""}

generate:
  out: .
${mode === "classic" ? "  mcp: classic\n" : ""}
python:
  floor: ${JSON.stringify(floor)}
${kitPublishBlock(publish)}${kitWebhooksBlock(api)}
# Names are yours. The generator reads only this file.
# naming:
#   resources:
#     customers: customers
#   methods:
#     "GET /v1/customers/{id}": retrieve
#   errors:
#     NotFoundError: ResourceNotFound
`;
}

/** The spec description as a single-line package.json summary: first sentence,
 *  whitespace collapsed, capped. Empty when the spec gives none (never invented). */
function packageDescription(api: ApiIR): string | undefined {
  const raw = api.description?.replace(/\s+/g, " ").trim();
  if (!raw) return undefined;
  const sentence = raw.split(/(?<=\.)\s/)[0] ?? raw;
  return sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence;
}

/** The tsconfig a consumer needs to typecheck the kit as-is: the surfaces import
 *  each other by ".ts" path, so allowImportingTsExtensions is required. The rest
 *  mirrors the options the compile gate uses, so `tsc -p tsconfig.json` agrees. */
function generateTsConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        allowImportingTsExtensions: true,
        lib: ["ES2022", "DOM", "DOM.Iterable"],
        skipLibCheck: true,
      },
      include: ["*.ts", "sdk/**/*.ts"],
    },
    null,
    2,
  )}\n`;
}

/** The spec copy a kit stores: the text as given, with one trailing newline. */
function storedSpec(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  return text.endsWith("\n") ? text : `${text}\n`;
}

/**
 * The graph as the kit's graph.ndjson describes it: its entry file is the kit's own spec copy (its name in the
 * kit, and the stored bytes when the kit stores one), so the file does not depend on where the spec was
 * generated from and a regeneration from the kit's copy writes the same bytes. The graph digest covers no source
 * identity, so it is unchanged.
 */
function kitGraph(graph: ApiGraph, entryName: string, stored: string | undefined): ApiGraph {
  const files = graph.source.files.map((file) => (file.role !== "entry"
    ? file
    : { ...file, uri: entryName, ...(stored !== undefined ? { digest: contentDigest(stored), bytes: Buffer.byteLength(stored) } : {}) }));
  return {
    ...graph,
    source: { ...graph.source, files, digest: filesDigest(files), inputBytes: files.reduce((total, file) => total + file.bytes, 0) },
  };
}

/** A group whose files render on the first call. `userOwned` names the files that are the user's once they exist. */
function group(name: string, render: () => Record<string, string>, userOwned?: () => readonly string[]): KitGroup {
  let files: Record<string, string> | undefined;
  const rendered = (): Record<string, string> => {
    // What the group before left behind is collected first on a large heap (src/memory.ts).
    collectGarbage();
    return render();
  };
  return { name, files: () => (files ??= rendered()), ...(userOwned ? { userOwned } : {}) };
}

/** A contract renderer's files as a group's record. A path the renderer writes twice is refused. */
function rendererFiles(surface: SurfaceId, renderer: SurfaceRenderer, ctx: SurfaceContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of renderer.files(ctx)) {
    if (file.path in out) throw new Error(`generateKit: the ${surface} renderer writes ${file.path} twice`);
    out[file.path] = file.text();
  }
  return out;
}

/** agent/runtime/**: the kit runtime bundle's files byte for byte, and the stamp naming the bundle. */
function agentRuntimeFiles(inputs: GenerationInputs): Record<string, string> {
  const bundle = inputs.agentRuntime();
  const out: Record<string, string> = {};
  for (const [path, text] of Object.entries(bundle.files)) out[`${LAYOUT.agent.runtime}/${path}`] = text;
  out[LAYOUT.agent.runtimeStamp] = `${JSON.stringify({ schema: bundle.schema, version: bundle.version, digest: bundle.digest }, null, 2)}\n`;
  return out;
}

/** Refuses a GET SSE operation with a body and a classic MCP kit above the tool cap, before anything renders. */
function refuseUnemittable(api: ApiIR, mode: McpMode, cap: number): void {
  for (const op of api.resources.flatMap((resource) => resource.operations)) {
    if (op.stream && op.method === "get" && op.body) {
      throw new Error(`GET SSE operation ${op.id} cannot declare a request body`);
    }
  }
  if (mode === "classic" && api.source.operationCount > cap) {
    throw new Error(
      `classic MCP mode refuses ${api.source.operationCount} operations: the cap is ${cap} tools. Use code mode, which is the default, for an API this size.`,
    );
  }
}

/** The emitter groups of one kit, in the kit's file order. */
export function kitGroups(build: KitBuild, classicCap: number): KitGroups {
  const { view: api, planned, options } = build;
  const mode = build.mcpMode;
  refuseUnemittable(api, mode, classicCap);
  // Which renderer writes the CLI, the MCP server and the docs (src/surfaces/registry.ts): the switch files, with
  // this generation's overrides. Legacy is today's groups, byte for byte.
  const renderers = selectRenderers(build.inputs.options.renderers);
  let table: KitTable | undefined;
  let context: SurfaceContext | undefined;
  // Built when a contract renderer first asks: a generation with the legacy renderers never builds the table.
  // The example catalog, and the programs the language packs print while each SDK group's EmitContext is alive
  // (design-pr7 S6-5): only when the docs or the CLI come from a contract renderer (CLI.md, cli-surface.json and leaf
  // help include tested examples too).
  let examples: { catalog: ExampleCatalog; programs: PackPrograms } | undefined;
  if (renderers.docs === "contract" || renderers.cli === "contract") {
    const catalog = buildCatalog(planned.model);
    examples = { catalog, programs: packPrograms(planned.model, catalog) };
  }
  const surfaceContext = (): SurfaceContext => {
    if (context) return context;
    const kitTable = (table ??= buildKitTable(build.graph, build.index, planned.model));
    const catalog = examples?.catalog ?? buildCatalog(planned.model);
    const deps = exampleDeps({ graph: build.graph, index: build.index, inputs: build.inputs }, examples?.programs ?? packPrograms(planned.model, catalog));
    return (context = {
      model: planned.model,
      table: kitTable,
      catalog,
      inputs: build.inputs,
      renderers,
      examples: exampleSet(planned.model, kitTable, catalog, deps, build.inputs.recordings),
      ...(build.graph.api.description !== undefined ? { description: build.graph.api.description } : {}),
    });
  };
  // One renderer per surface for the generation; its account of what it wrote joins the collectors for bind, and its
  // contract section and notices are read from the same instance.
  const instances = new Map<SurfaceId, SurfaceRenderer>();
  const rendererOf = (surface: SurfaceId): SurfaceRenderer => {
    let renderer = instances.get(surface);
    if (!renderer) instances.set(surface, (renderer = SURFACES[surface]()));
    return renderer;
  };
  const contractGroup = (surface: SurfaceId) => (): Record<string, string> => {
    const renderer = rendererOf(surface);
    const files = rendererFiles(surface, renderer, surfaceContext());
    emitted.push(renderer.emitted(surfaceContext()));
    return files;
  };
  const pythonFloor = parsePythonFloor(options.pythonFloor).text;
  const identity = planned.model.identity;
  const emitted: EmittedSymbols[] = [];
  const version = identity.version;
  const resolvedNames = packageNamesOf(identity);
  // Read once: the TSDoc examples and the docs share these hints (the projection of the view's graph).
  const hints = options.exampleHints ?? viewExampleHints(api, options.specText);
  // What the SDKs, the CLI and the docs send: the view with the model's auth fallback in it. The MCP server plan
  // reads the view itself and sends the fallback on its own.
  const sent = adapterAuthView(api, planned.model);

  // The three SDK packs (src/emit/registry.ts). Each renders once; its account of what it wrote joins the
  // collectors when it renders.
  const sdk = new Map(sdkGroups(planned.model, build.graph, build.index, build.inputs, examples ? { registry: capturingPacks(examples.programs) } : {}).map((entry) => [entry.target, entry] as const));
  const reported = new Set<SdkTarget>();
  const sdkOf = (target: SdkTarget): SdkGroupRun => {
    const run = sdk.get(target)!.run();
    if (!reported.has(target)) {
      reported.add(target);
      emitted.push(...run.emitted);
    }
    return run;
  };
  const ts = group("ts", () => ({
    ...sdkOf("ts").files,
    "tsconfig.json": generateTsConfig(),
    "adapter.ts": generateAdapterTs(api),
    ...(api.webhooks?.events.length ? { "webhooks.ts": generateWebhooksTs(api, planned) } : {}),
  }), () => sdkOf("ts").userOwned);
  const python = group("python", () => ({
    ...sdkOf("python").files,
    "adapter.py": generateAdapterPy(api),
    ...(api.webhooks?.events.length ? { "webhooks.py": generateWebhooksPyRoot(api, resolvedNames.pythonImport) } : {}),
  }), () => sdkOf("python").userOwned);
  const go = group("go", () => ({ ...sdkOf("go").files }), () => sdkOf("go").userOwned);
  // The kit's lockstep.yaml: the user's, else the one this generate writes. The stats stamp hashes it.
  const projectText = build.projectFileText !== undefined
    ? build.projectFileText
    : options.specText !== undefined && build.writeProjectFile
      ? generateKitProject(api, pythonFloor, mode, identity.credentialEnv, declaredPublish(options))
      : undefined;
  // The vendoring stamp and the stats stamp.
  const runtimeFiles = group("runtime", (): Record<string, string> => {
    const runs = (["ts", "python", "go"] as const).map((target) => sdkOf(target));
    return {
      [RUNTIME_STAMP_FILE]: formatRuntimeStamp(runs.map((run) => run.stamp), runs.flatMap((run) => run.userOwned)),
      [STATS_FILE]: formatStats(kitStats(planned.model, build.inputs, runs, projectText)),
    };
  });
  // The shared agent files: the kit runtime and the kit table, once, when the CLI or the MCP server is a contract renderer.
  const agent = group("agent", () => ({
    ...agentRuntimeFiles(build.inputs),
    ...tableKitFiles((table ??= buildKitTable(build.graph, build.index, planned.model)), LAYOUT.agent.table),
  }));
  const cli = group("cli", renderers.cli === "contract" ? contractGroup("cli") : () => {
    const out = generateCli(sent, planned, resolvedNames.npmBin, version, emitted);
    return { "cli.ts": out.cliTs, "CLI.md": out.reference };
  });
  let mcpPlan: McpServerPlan | undefined;
  const mcp = group("mcp", renderers.mcp === "contract" ? contractGroup("mcp") : () => {
    const plan = buildMcpServerPlan(api, mcpOperationSeeds(api, planned), {
      config: options.mcpServer,
      version,
      authSchemes: mcpServerAuthSchemes(api),
      bin: mcpServerBinName(resolvedNames.npmBin),
      kit: identity,
    });
    mcpPlan = plan;
    // The MCP server's tool table, for bind: one tool per operation.
    emitted.push({
      target: "mcp",
      operations: plan.operations.flatMap((row) => {
        const key = planned.routes.get(`${row.method.toUpperCase()} ${row.path} ${row.operationId}`);
        return key ? [{ key, path: [row.tool] }] : [];
      }),
    });
    return {
      "mcp.ts": mode === "classic" ? generateClassicMcp(api, planned) : generateMcp(api, planned),
      "mcp-server.ts": generateMcpServer(plan, identity.clientClass.ts),
      [`bin/${mcpServerBinName(resolvedNames.npmBin)}.mjs`]: generateMcpServerBin(),
      "MCP.md": generateMcpDoc(plan, { npm: resolvedNames.npm, bin: mcpServerBinName(resolvedNames.npmBin) }),
    };
  });
  // What the packages and compiled groups read: the SDK, CLI and MCP sources and the native packs' package files.
  let artifactInputs: { sources: PackageArtifactSources; options: PackageArtifactOptions } | undefined;
  const packageInputs = () => {
    if (artifactInputs) return artifactInputs;
    const tsFiles = ts.files();
    const pyFiles = python.files();
    const tsRun = sdkOf("ts");
    const pyRun = sdkOf("python");
    // A native pack's package files replace this group's rendering for that language.
    const native = {
      ...(tsRun.packageFiles ? { ts: tsRun.packageFiles } : {}),
      ...(pyRun.packageFiles ? { python: pyRun.packageFiles } : {}),
    };
    // The CLI and MCP compile inputs come only from the legacy renderers; a contract renderer ships the compiled
    // kit runtime instead, and writes its own launcher (src/surfaces/layout.ts).
    return (artifactInputs = {
      sources: {
        sdkTs: tsFiles["sdk.ts"] ?? "",
        sdkPy: pyFiles["sdk.py"] ?? "",
        ...(renderers.cli === "legacy" ? { cliTs: cli.files()["cli.ts"]! } : {}),
        ...(renderers.mcp === "legacy" ? { mcpTs: mcp.files()["mcp.ts"]!, mcpServerTs: mcp.files()["mcp-server.ts"]! } : {}),
        ...(tsFiles["webhooks.ts"] !== undefined ? { webhooksTs: tsFiles["webhooks.ts"] } : {}),
        ...(pyFiles["webhooks.py"] !== undefined ? { webhooksPy: generateWebhooksPy(api, planned, pythonFloor) } : {}),
        ...(native.ts || native.python ? { native } : {}),
      },
      options: {
        publish: options.publish,
        names: resolvedNames,
        version,
        pythonRequires: pythonRequires(parsePythonFloor(pythonFloor)),
        description: packageDescription(api),
      },
    });
  };
  // The package files without the compiled surfaces, so everything a typecheck of the kit reads (package.json
  // included) has rendered before the compile, the slowest part of generation, starts (src/emit/early-gates.ts).
  // The compile of the CLI and MCP modules starts once their sources and the package files have rendered (on
  // generate's transpile workers, src/ts-transpile.ts); the compiled group, rendered last, waits for it, so the
  // compile overlaps the docs, the manifests and the release files.
  let compiling: (() => Record<string, string>) | undefined;
  const startCompile = () => (compiling ??= startTypeScriptArtifacts(packageInputs().sources));
  const packages = group("packages", () => {
    const files = packageArtifactFiles(api, packageInputs().sources, packageInputs().options, { compiled: false });
    startCompile();
    return files;
  });
  // The compiled CLI and MCP modules, less the files the packages group writes in their place (a native SDK's
  // root entries).
  const compiled = group("compiled", () => {
    const own = packages.files();
    return Object.fromEntries(Object.entries(startCompile()()).filter(([path]) => !(path in own)));
  });
  const docsGroup = group("docs", () => {
    const docOptions = hints ? { ...options, exampleHints: hints } : options;
    const files: Record<string, string> = renderers.docs === "contract"
      ? {
        // What the contract renderer does not replace keeps its writer: the quickstart programs and package tests
        // the release workflow runs, and the release notes (design-pr7 stage d1).
        ...generateQuickstarts(sent, options.publish, planned),
        ...kitReleaseNoteFiles(sent, { planned, version, release: build.release, ...(build.previous ? { previous: build.previous } : {}), options: docOptions }),
        ...contractGroup("docs")(),
      }
      : {
        ...generateQuickstarts(sent, options.publish, planned),
        ...kitDocFiles(sent, { planned, mode, names: resolvedNames, version, pythonFloor, release: build.release, ...(build.previous ? { previous: build.previous } : {}), options: docOptions }, emitted),
      };
    // api.md: the docs' route tables, then one section per native SDK in the line form the api.md reader parses.
    const sections = (["ts", "python", "go"] as const).map((target) => sdkOf(target).apiMd).filter((section): section is string => section !== undefined);
    if (files["api.md"] !== undefined && sections.length > 0) files["api.md"] = `${files["api.md"].trimEnd()}\n\n${sections.join("\n")}`;
    return files;
  });
  // Every emitter's own account of what it wrote, against the model: a missing or different name fails here,
  // before the manifests are written (design-pr3 4.16).
  let bound = false;
  const bindAll = (): void => {
    if (bound) return;
    for (const emitter of [ts, python, go, cli, mcp, docsGroup]) emitter.files();
    bind(planned.model, emitted);
    bound = true;
  };
  const manifests = group("manifests", () => {
    bindAll();
    const surfacePlan = planned.surface;
    return {
      "surface-manifest.json": `${JSON.stringify({ version: surfacePlan.version, operations: surfacePlan.operations, ...(surfacePlan.namespaces ? { namespaces: surfacePlan.namespaces } : {}) }, null, 2)}\n`,
      [SURFACE_MANIFEST_V2_FILE]: `${JSON.stringify(surfaceManifestOf(planned.model, planned.graph, emitted, renderers.mcp === "contract" ? { mcpRenderer: "contract" } : undefined), null, 2)}\n`,
      [SURFACE_CONTRACT_FILE]: `${JSON.stringify(surfaceContractOf(planned.model, contractSections()), null, 2)}\n`,
    };
  });
  // The CLI and MCP sections of surface-contract.json come from their contract renderers; a legacy surface leaves its own empty.
  const contractSections = (): SurfaceContractSections => Object.assign({}, ...(["cli", "mcp"] as const)
    .filter((surface) => renderers[surface] === "contract")
    .map((surface) => rendererOf(surface).contract?.(surfaceContext()) ?? {}));
  const release = group("release", () => ({
    "ci/lockstep.yml": renderReleaseWorkflow({
      publish: options.publish ?? {},
      names: resolvedNames,
      version,
      pythonFloor,
      source: kitSourceName(api),
      lockstepAction: options.lockstepAction,
      auth: authOf(api).kind !== "none",
      credentialEnv: identity.credentialEnv,
      baseUrlEnv: identity.baseUrlEnv,
      // The packed-kit CLI and MCP jobs, only for a surface a contract renderer writes (src/surfaces/kit-ci.ts).
      ...(needsAgentFiles(renderers) ? { agentSurfaces: { identity, plan: installPlan(identity, build.inputs.options.registries), renderers: { cli: renderers.cli, mcp: renderers.mcp } } } : {}),
    }),
    "ci/canonicalize-npm.mjs": renderCanonicalNpmScript(),
    ...(projectText !== undefined ? { "lockstep.yaml": projectText } : {}),
  }));
  const source = group("source", () => (options.specText !== undefined ? { [kitSourceName(api)]: storedSpec(options.specText)! } : {}));
  const graphFile = group("graph", () => ({ [GRAPH_FILE]: [...graphLines(kitGraph(build.graph, kitSourceName(api), storedSpec(options.specText)))].map((line) => `${line}\n`).join("") }));
  const lockFile = group("lock", () => ({ [LOCKFILE_NAME]: formatLock(build.lock) }));
  // The agent group exists only when a contract renderer needs it, so a legacy generation renders the groups it always did.
  const ordered = [source, graphFile, lockFile, ts, python, go, runtimeFiles, ...(needsAgentFiles(renderers) ? [agent] : []), cli, mcp, packages, docsGroup, manifests, release, compiled];
  // The release manifest binds exact archive paths. The artifact manifest then binds every generated byte except
  // itself, avoiding a recursive hash. Both read every file before them.
  const releaseManifests = group("release-manifests", () => {
    const files: Record<string, string> = {};
    for (const earlier of ordered) Object.assign(files, earlier.files());
    // A user-owned file (a hooks stub) is the user's to edit: no manifest binds its bytes.
    const userOwned = new Set(ordered.flatMap((earlier) => earlier.userOwned?.() ?? []));
    // Both manifests are members of the archives the release manifest lists, so both paths exist before it renders.
    files["artifact-manifest.json"] = "";
    files["release-manifest.json"] = "";
    files["release-manifest.json"] = renderReleaseManifest(api, files, resolvedNames, version);
    const pin = parseLockstepActionPin(files["ci/lockstep.yml"] ?? "");
    return {
      "release-manifest.json": files["release-manifest.json"],
      // The generator the artifact manifest records: this Lockstep and the pin the rendered workflow runs.
      "artifact-manifest.json": renderArtifactManifest(api, Object.fromEntries(Object.entries(files).filter(([path]) => !userOwned.has(path))), { name: build.generator.name, version: build.generator.version, ...(pin ? { action: pin } : {}) }),
    };
  });
  return {
    groups: [...ordered, releaseManifests],
    notices: () => {
      if (renderers.mcp === "contract") return rendererOf("mcp").notices?.(surfaceContext()) ?? [];
      if (!mcpPlan) mcp.files();
      return mcpPlan!.notices;
    },
  };
}
