/**
 * The legacy emitters as the emitter groups generateKit renders (design-pr3
 * 4.18, M2.3): what the legacy generateSurfaces did in one function, cut into groups that
 * each render when first reached (cut C5: lazy per group, not per file). The
 * groups come in the kit's fixed order: the source copy, the graph, the lock,
 * the TypeScript, Python and Go SDKs, the CLI, the MCP server, the packages,
 * the docs, the surface manifests, the release files and the project file,
 * and the release and artifact manifests last. bind() runs once every emitter
 * group has rendered, before the manifests.
 *
 * Pure: every input is in the KitBuild. It reads no file and no environment.
 * It imports src/legacy-emit/plan.ts for types only.
 */
import { collectGarbage } from "../memory.js";
import { generateGoKit, type GoKitPlan } from "../go/emit.js";
import { generateAdapterPy, generateAdapterTs } from "../adapter.js";
import { parsePythonFloor, pythonRequires } from "../python-floor.js";
import { parseLockstepActionPin, renderReleaseWorkflow } from "../ci-workflow.js";
import type { GeneratorIdentity } from "../generator-identity.js";
import { renderCanonicalNpmScript } from "../canonical-npm.js";
import { packageArtifactFiles, packageNamesOf } from "../package-artifacts.js";
import { buildMcpServerPlan, generateMcpDoc, generateMcpServer, generateMcpServerBin, mcpServerBinName, type McpServerPlan } from "../mcp-server.js";
import { renderArtifactManifest, renderReleaseManifest } from "../release-artifacts.js";
import { viewExampleHints } from "../graph/legacy.js";
import { graphLines, GRAPH_FILE } from "../graph/serialize.js";
import type { ApiGraph } from "../graph/types.js";
import { contentDigest, filesDigest } from "../source/document.js";
import type { ApiIR } from "../ir.js";
import type { PublishConfig } from "../project.js";
import { tsSdkModuleFiles } from "../ts-sdk-modules.js";
import { formatLock, LOCKFILE_NAME, type LockV2 } from "../lock/v2.js";
import { operationUnitKeys } from "../client/units.js";
import { bind, type EmittedSymbols } from "../client/bind.js";
import { surfaceContractOf, surfaceManifestOf, SURFACE_CONTRACT_FILE, type SurfaceBindingExtras } from "../client/manifest.js";
import { SURFACE_MANIFEST_V2_FILE } from "../surface/manifest.js";
import type { McpMode } from "../kit/options.js";
import type { ReleaseState } from "../kit/release.js";
import { authOf, declaredRegistries, defaultOperationDocs, kitSourceName, type DocsLookup } from "./shared.js";
import { TS_MODULE_MARK, tsSdkBrand, stripTsModuleMarks } from "./ts.js";
import { generateTsSdkMarked } from "./ts-runtime.js";
import { generatePySdk } from "./py.js";
import { generateCli } from "./cli.js";
import { generateMcp, mcpServerAuthSchemes, mcpOperationSeeds, generateClassicMcp } from "./mcp-code.js";
import { generateQuickstarts, kitDocFiles, type PreviousKit } from "./docs.js";
import { generateWebhooksTs, generateWebhooksPy } from "./webhooks.js";
import { adapterAuthView, legacyKeyOf, type LegacyNames } from "./adapter.js";
import type { GenerateOptions } from "./plan.js";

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
}

/** One emitter group: its files, rendered on the first call and kept. */
export interface KitGroup {
  readonly name: string;
  files(): Readonly<Record<string, string>>;
}

export interface KitGroups {
  readonly groups: readonly KitGroup[];
  /** The operator notices of this generation (the MCP server plan's). Renders the MCP group when first read. */
  notices(): readonly string[];
}

function applyErrorNames(source: string, errors: Record<string, string>): string {
  let out = source;
  for (const [from, to] of Object.entries(errors)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(from) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(to)) continue;
    out = out.split(from).join(to);
  }
  return out;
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

/**
 * The docs an operation's comments print: the written lock's docs for the operation (carried there only while
 * its contract is unchanged, so they are current), else the spec's default docs.
 */
function lockDocs(planned: LegacyNames, lock: LockV2): DocsLookup {
  const units = operationUnitKeys(planned.graph);
  return (op) => {
    const unitKey = units.get(legacyKeyOf(planned, op));
    const unit = unitKey ? lock.units[unitKey] : undefined;
    if (unit?.docs) return { docs: unit.docs, polished: Boolean(unit.polishVersion) };
    return { docs: defaultOperationDocs(op), polished: false };
  };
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

/** A group whose files render on the first call. */
function group(name: string, render: () => Record<string, string>): KitGroup {
  let files: Record<string, string> | undefined;
  const rendered = (): Record<string, string> => {
    // What the group before left behind is collected first on a large heap (src/memory.ts).
    collectGarbage();
    return render();
  };
  return { name, files: () => (files ??= rendered()) };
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
  const pythonFloor = parsePythonFloor(options.pythonFloor).text;
  const identity = planned.model.identity;
  const emitted: EmittedSymbols[] = [];
  const docs = lockDocs(planned, build.lock);
  const errorNames = options.naming?.errors;
  const version = identity.version;
  const resolvedNames = packageNamesOf(identity);
  // Read once: the TSDoc examples and the docs share these hints (the projection of the view's graph).
  const hints = options.exampleHints ?? viewExampleHints(api, options.specText);
  // What the SDKs, the CLI and the docs send: the view with the model's auth fallback in it. The MCP server plan
  // reads the view itself and sends the fallback on its own.
  const sent = adapterAuthView(api, planned.model);

  // The TypeScript SDK renders once. One emitter, two layouts: sdk.ts is the modules joined, sdk/ is the modules apart.
  let tsOut: { sdkTs: string; modules: Record<string, string> } | undefined;
  const tsSdk = (): { sdkTs: string; modules: Record<string, string> } => {
    if (tsOut) return tsOut;
    let sdkMarked = generateTsSdkMarked(sent, planned, options.style, docs, tsSdkBrand(identity), hints, emitted);
    if (errorNames) sdkMarked = applyErrorNames(sdkMarked, errorNames);
    tsOut = { sdkTs: stripTsModuleMarks(sdkMarked), modules: tsSdkModuleFiles(sdkMarked, TS_MODULE_MARK) };
    return tsOut;
  };
  const ts = group("ts", () => ({
    "sdk.ts": tsSdk().sdkTs,
    ...tsSdk().modules,
    "tsconfig.json": generateTsConfig(),
    "adapter.ts": generateAdapterTs(api),
    ...(api.webhooks?.events.length ? { "webhooks.ts": generateWebhooksTs(api, planned) } : {}),
  }));
  // The Python SDK renders once: sdk.py and its modules (the packages group puts the modules under src/).
  let pythonOut: { sdkPy: string; modules: Record<string, string> } | undefined;
  const pythonSdk = (): { sdkPy: string; modules: Record<string, string> } => {
    if (pythonOut) return pythonOut;
    const out = generatePySdk(sent, options.pythonLie, planned, pythonFloor, options.style, docs, emitted);
    pythonOut = errorNames
      ? { sdkPy: applyErrorNames(out.singleFile, errorNames), modules: Object.fromEntries(Object.entries(out.modules).map(([file, text]) => [file, applyErrorNames(text, errorNames)])) }
      : { sdkPy: out.singleFile, modules: out.modules };
    return pythonOut;
  };
  const python = group("python", () => ({
    "sdk.py": pythonSdk().sdkPy,
    "adapter.py": generateAdapterPy(api),
    ...(api.webhooks?.events.length ? { "webhooks.py": generateWebhooksPy(api, planned, pythonFloor) } : {}),
  }));
  let goPlan: GoKitPlan | undefined;
  const go = group("go", () => {
    const goKit = generateGoKit(sent, {
      planned,
      version,
      product: identity.clientClass.ts.replace(/Client$/, "") || api.name,
      repository: options.publish?.repository,
    });
    goPlan = goKit.plan;
    emitted.push(goKit.emitted);
    return goKit.files;
  });
  // What only the Go emitter decides (the body and params types, the path argument scalars), for the v2 manifest.
  const goExtras = (): SurfaceBindingExtras => {
    go.files();
    const ops = api.resources.flatMap((resource) => resource.operations);
    return {
      go: new Map((goPlan?.operations ?? []).flatMap((row) => {
        const op = ops[row.index];
        if (!op) return [];
        return [[legacyKeyOf(planned, op), {
          pathArgs: row.pathArgs.map((arg) => ({ wire: arg.wire, scalar: arg.scalar })),
          ...(row.body ? { body: { type: row.body.type, optional: row.body.optional, encoding: row.body.encoding } } : {}),
          ...(row.params ? { params: { type: row.params.type, byValue: row.params.byValue } } : {}),
        }] as const];
      })),
    };
  };
  const cli = group("cli", () => {
    const out = generateCli(sent, planned, resolvedNames.npmBin, version, emitted);
    return { "cli.ts": out.cliTs, "CLI.md": out.reference };
  });
  let mcpPlan: McpServerPlan | undefined;
  const mcp = group("mcp", () => {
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
  const packages = group("packages", () => {
    const tsFiles = ts.files();
    const pyFiles = python.files();
    return packageArtifactFiles(
      api,
      {
        sdkTs: tsSdk().sdkTs,
        sdkPy: pythonSdk().sdkPy,
        pyModules: pythonSdk().modules,
        cliTs: cli.files()["cli.ts"]!,
        mcpTs: mcp.files()["mcp.ts"]!,
        mcpServerTs: mcp.files()["mcp-server.ts"]!,
        sdkModules: tsSdk().modules,
        ...(tsFiles["webhooks.ts"] !== undefined ? { webhooksTs: tsFiles["webhooks.ts"] } : {}),
        ...(pyFiles["webhooks.py"] !== undefined ? { webhooksPy: pyFiles["webhooks.py"] } : {}),
      },
      {
        publish: options.publish,
        names: resolvedNames,
        version,
        pythonRequires: pythonRequires(parsePythonFloor(pythonFloor)),
        description: packageDescription(api),
      },
    );
  });
  const docsGroup = group("docs", () => ({
    ...generateQuickstarts(sent, options.publish, planned),
    ...kitDocFiles(sent, { planned, mode, names: resolvedNames, version, pythonFloor, release: build.release, ...(build.previous ? { previous: build.previous } : {}), options: hints ? { ...options, exampleHints: hints } : options }, emitted),
  }));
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
      [SURFACE_MANIFEST_V2_FILE]: `${JSON.stringify(surfaceManifestOf(planned.model, planned.graph, emitted, goExtras()), null, 2)}\n`,
      [SURFACE_CONTRACT_FILE]: `${JSON.stringify(surfaceContractOf(planned.model), null, 2)}\n`,
    };
  });
  const release = group("release", () => ({
    "ci/lockstep.yml": renderReleaseWorkflow({
      publish: options.publish ?? {},
      names: resolvedNames,
      version,
      pythonFloor,
      source: kitSourceName(api),
      lockstepAction: options.lockstepAction,
      auth: authOf(api).kind !== "none",
    }),
    "ci/canonicalize-npm.mjs": renderCanonicalNpmScript(),
    ...(build.projectFileText !== undefined
      ? { "lockstep.yaml": build.projectFileText }
      : options.specText !== undefined && build.writeProjectFile
        ? { "lockstep.yaml": generateKitProject(api, pythonFloor, mode, identity.credentialEnv, declaredPublish(options)) }
        : {}),
  }));
  const source = group("source", () => (options.specText !== undefined ? { [kitSourceName(api)]: storedSpec(options.specText)! } : {}));
  const graphFile = group("graph", () => ({ [GRAPH_FILE]: [...graphLines(kitGraph(build.graph, kitSourceName(api), storedSpec(options.specText)))].map((line) => `${line}\n`).join("") }));
  const lockFile = group("lock", () => ({ [LOCKFILE_NAME]: formatLock(build.lock) }));
  const ordered = [source, graphFile, lockFile, ts, python, go, cli, mcp, packages, docsGroup, manifests, release];
  // The release manifest binds exact archive paths. The artifact manifest then binds every generated byte except
  // itself, avoiding a recursive hash. Both read every file before them.
  const releaseManifests = group("release-manifests", () => {
    const files: Record<string, string> = {};
    for (const earlier of ordered) Object.assign(files, earlier.files());
    // Both manifests are members of the archives the release manifest lists, so both paths exist before it renders.
    files["artifact-manifest.json"] = "";
    files["release-manifest.json"] = "";
    files["release-manifest.json"] = renderReleaseManifest(api, files, resolvedNames, version);
    const pin = parseLockstepActionPin(files["ci/lockstep.yml"] ?? "");
    return {
      "release-manifest.json": files["release-manifest.json"],
      // The generator the artifact manifest records: this Lockstep and the pin the rendered workflow runs.
      "artifact-manifest.json": renderArtifactManifest(api, files, { name: build.generator.name, version: build.generator.version, ...(pin ? { action: pin } : {}) }),
    };
  });
  return {
    groups: [...ordered, releaseManifests],
    notices: () => {
      if (!mcpPlan) mcp.files();
      return mcpPlan!.notices;
    },
  };
}
