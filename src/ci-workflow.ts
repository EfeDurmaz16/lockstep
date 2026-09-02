import type { PublishConfig } from "./project.js";
import { ARTIFACT_NODE_VERSION, ARTIFACT_NPM_VERSION, ARTIFACT_PYTHON_BUILD_VERSION } from "./artifact-toolchain.js";

/** Legacy sampled conformance workflow. Kept stable for audit folders and old
 * generated-kit callers while release-capable kits adopt renderReleaseWorkflow. */
export function renderCi(): string {
  return `name: lockstep
on:
  push:
  pull_request:
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      # Install the Lockstep CLI, then run the sampled temporary-surface checks.
      - run: lockstep inspect
      - run: lockstep generate
      - run: lockstep check
`;
}

export interface ReleaseWorkflowOptions {
  publish: PublishConfig;
  /** Resolved local kit names. Generator-derived names prove local artifacts,
   * but only explicit publish.* identities create registry jobs. */
  names?: { npm: string; npmBin: string; pythonDistribution: string; pythonImport: string };
  version?: string;
  nodeVersion?: string;
  nodeFloor?: string;
  pythonVersion?: string;
  pythonFloor?: string;
  defaultBranch?: string;
  /** Preserved kit source the sampled conformance job regenerates from. */
  source?: "openapi.yaml" | "schema.graphql";
}

const ACTION = {
  checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  setupNode: "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0",
  setupPython: "actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0",
  uploadArtifact: "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1",
  downloadArtifact: "actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1",
  publishPypi: "pypa/gh-action-pypi-publish@dc37677b2e1c63e2034f94d8a5b11f265b73ba33 # v1.14.2",
} as const;

function lineIf(condition: unknown, lines: string[]): string[] {
  return condition ? lines : [];
}

/** Render the generated kit's complete verify and release workflow. The build
 * job has no OIDC permission or registry credentials. Registry jobs receive
 * the immutable, commit-addressed artifact and cannot rebuild it. */
export function renderReleaseWorkflow(options: ReleaseWorkflowOptions): string {
  const { publish } = options;
  const version = options.version ?? publish.version;
  if (!version) throw new Error("release workflow requires an SDK version");
  const releaseAuthority = Boolean(publish.version && publish.repository);
  const publishNpm = Boolean(releaseAuthority && publish.npm?.name);
  const publishPypi = Boolean(releaseAuthority && publish.pypi?.distribution && publish.pypi.import);

  const node = options.nodeVersion ?? "26";
  const nodeFloor = options.nodeFloor ?? "22";
  const python = options.pythonVersion ?? "3.14";
  const pythonFloor = options.pythonFloor ?? "3.9";
  const nodeRuntimes = [...new Set([nodeFloor, node])];
  const pythonRuntimes = [...new Set([pythonFloor, python])];
  const branch = options.defaultBranch ?? "main";
  const source = options.source ?? "openapi.yaml";
  const artifact = "release-dists-${{ github.sha }}";
  const npmAccess = publish.npm?.access ?? (publish.npm?.name?.startsWith("@") ? "public" : undefined);
  const npmName = options.names?.npm ?? publish.npm?.name ?? "";
  const npmBin = options.names?.npmBin ?? publish.npm?.bin ?? npmName.split("/").at(-1) ?? "";
  const npmPackageDir = `.artifact-proof/npm/node_modules/${npmName}`;
  const pythonImport = options.names?.pythonImport ?? publish.pypi?.import ?? "";
  if (!npmName || !npmBin || !pythonImport || !(options.names?.pythonDistribution ?? publish.pypi?.distribution)) {
    throw new Error("release workflow requires resolved npm and Python kit names");
  }

  return [
    "name: verify and release generated SDKs",
    "",
    "on:",
    "  pull_request:",
    "  push:",
    `    branches: [${branch}]`,
    "    tags: ['v*']",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  conformance:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    `      - uses: ${ACTION.checkout}`,
    `      - uses: ${ACTION.setupNode}`,
    "        with:",
    `          node-version: ${JSON.stringify(node)}`,
    "      # Install the Lockstep CLI, then run the sampled temporary-surface checks from the preserved source.",
    `      - run: lockstep inspect ${source}`,
    `      - run: lockstep generate ${source}`,
    `      - run: lockstep check ${source}`,
    "  build:",
    "    needs: conformance",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: read",
    "    steps:",
    `      - uses: ${ACTION.checkout}`,
    "        with:",
    "          fetch-depth: 0",
    `      - uses: ${ACTION.setupNode}`,
    "        with:",
    `          node-version: ${JSON.stringify(ARTIFACT_NODE_VERSION)}`,
    "          package-manager-cache: false",
    `      - uses: ${ACTION.setupPython}`,
    "        with:",
    `          python-version: ${JSON.stringify(python)}`,
    "      - name: Install credential-free proof tools",
    "        run: |",
    `          npm install --global --ignore-scripts --no-audit --no-fund npm@${ARTIFACT_NPM_VERSION}`,
    `          test "$(npm --version)" = "${ARTIFACT_NPM_VERSION}"`,
    "          npm install --ignore-scripts --no-audit --no-fund",
    `          python -m pip install --disable-pip-version-check build==${ARTIFACT_PYTHON_BUILD_VERSION}`,
    "      - name: Verify version, tag, changelog, and IR release authority",
    "        run: |",
    "          mkdir -p .artifact-proof",
    "          previous_ref=\"\"",
    "          if [ \"$GITHUB_EVENT_NAME\" = \"pull_request\" ]; then",
    "            previous_ref=\"origin/$GITHUB_BASE_REF:release-manifest.json\"",
    "          elif [ \"$GITHUB_REF_TYPE\" = \"branch\" ]; then",
    "            previous_ref=\"${{ github.event.before }}:release-manifest.json\"",
    "          else",
    "            current_manifest=\"$(git rev-parse HEAD:release-manifest.json)\"",
    "            while IFS= read -r commit; do",
    "              candidate=\"$commit:release-manifest.json\"",
    "              if git cat-file -e \"$candidate\" 2>/dev/null; then",
    "                candidate_manifest=\"$(git rev-parse \"$candidate\")\"",
    "                if [ \"$candidate_manifest\" != \"$current_manifest\" ]; then previous_ref=\"$candidate\"; break; fi",
    "              fi",
    "            done < <(git rev-list --first-parent --skip=1 HEAD)",
    "          fi",
    "          if [ -n \"$previous_ref\" ] && git cat-file -e \"$previous_ref\" 2>/dev/null; then",
    "            git show \"$previous_ref\" > .artifact-proof/previous-release-manifest.json",
    "          elif [ -f .lockstep-initial-release.json ]; then",
    "            cp .lockstep-initial-release.json .artifact-proof/initial-release.json",
    "          else",
    "            echo 'No previous release manifest. Commit a reviewed .lockstep-initial-release.json attestation for the first release.' >&2",
    "            echo 'Schema: {\"format\":1,\"initialRelease\":true,\"version\":\"<release version>\",\"irSha256\":\"<release manifest IR hash>\"}' >&2",
    "            exit 1",
    "          fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\"package.json\",\"utf8\")); const m=JSON.parse(fs.readFileSync(\"release-manifest.json\",\"utf8\")); const py=fs.readFileSync(\"pyproject.toml\",\"utf8\"); if(p.version!==m.version || !py.includes(`version = \"${m.version}\"`)) throw new Error(\"release authority mismatch\"); if(process.env.GITHUB_REF_TYPE===\"tag\" && process.env.GITHUB_REF_NAME!==`v${m.version}`) throw new Error(\"tag and package version disagree\"); const c=fs.readFileSync(\"CHANGELOG.md\",\"utf8\"); if(!c.includes(`## [${m.version}]`) && !c.includes(`## ${m.version}`)) throw new Error(\"changelog version missing\"); const prevPath=\".artifact-proof/previous-release-manifest.json\"; const initialPath=\".artifact-proof/initial-release.json\"; if(fs.existsSync(prevPath)){const prev=JSON.parse(fs.readFileSync(prevPath,\"utf8\")); if(prev.version===m.version && prev.irSha256!==m.irSha256) throw new Error(\"changed IR cannot reuse the same SDK version\"); if(prev.version===m.version && prev.generatedSha256!==m.generatedSha256) throw new Error(\"changed generated bytes cannot reuse the same SDK version\");}else{const initial=JSON.parse(fs.readFileSync(initialPath,\"utf8\")); if(initial?.format!==1 || initial?.initialRelease!==true || initial?.version!==m.version || initial?.irSha256!==m.irSha256) throw new Error(\"initial release attestation must bind this version and IR SHA-256\");}'",
    "      - name: Pack npm and prove exact contents",
    "        run: |",
    "          mkdir -p release/npm .artifact-proof/npm .artifact-proof/repro/npm",
    "          npm pack --dry-run --json --ignore-scripts > .artifact-proof/npm-pack.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const m=JSON.parse(fs.readFileSync(\"release-manifest.json\",\"utf8\")); const p=JSON.parse(fs.readFileSync(\".artifact-proof/npm-pack.json\",\"utf8\"))[0]; const a=p.files.map((x)=>x.path).sort(); const e=[...m.npm.files].sort(); if(JSON.stringify(a)!==JSON.stringify(e)) throw new Error(\"npm tarball contents differ from release manifest\")'",
    "          npm pack --ignore-scripts --pack-destination release/npm",
    "          npm pack --ignore-scripts --pack-destination .artifact-proof/repro/npm",
    "          node ci/canonicalize-npm.mjs release/npm/*.tgz",
    "          node ci/canonicalize-npm.mjs .artifact-proof/repro/npm/*.tgz",
    "          python -c 'import json,sys,tarfile; archive=tarfile.open(sys.argv[1],\"r:gz\"); members=archive.getmembers(); assert all(member.isfile() for member in members); names=[member.name for member in members]; assert all(name.startswith(\"package/\") for name in names); print(json.dumps([name[len(\"package/\"):] for name in names],separators=(\",\",\":\")))' release/npm/*.tgz > .artifact-proof/npm-final.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const m=JSON.parse(fs.readFileSync(\"release-manifest.json\",\"utf8\")); const a=JSON.parse(fs.readFileSync(\".artifact-proof/npm-final.json\",\"utf8\")).sort(); const e=[...m.npm.files].sort(); if(a.length!==e.length || JSON.stringify(a)!==JSON.stringify(e)) throw new Error(\"final npm tarball contents differ from release manifest\")'",
    "          cmp release/npm/*.tgz .artifact-proof/repro/npm/*.tgz",
    "      - name: Prove fresh ESM, CommonJS, types, CLI, MCP, and TypeScript quickstart",
    "        run: |",
    "          npm install --ignore-scripts --no-audit --no-fund --prefix .artifact-proof/npm ./release/npm/*.tgz",
    `          (cd .artifact-proof/npm && node --input-type=module --eval 'import * as sdk from ${JSON.stringify(npmName)}; if(!Object.keys(sdk).length) throw new Error(\"no ESM exports\")')`,
    `          (cd .artifact-proof/npm && node --eval 'const sdk=require(${JSON.stringify(npmName)}); if(!Object.keys(sdk).length) throw new Error(\"no CommonJS exports\")')`,
    `          printf 'import * as sdk from ${JSON.stringify(npmName)};\\nvoid sdk;\\n' > .artifact-proof/npm/consumer.mts`,
    `          printf 'import sdk = require(${JSON.stringify(npmName)});\\nvoid sdk;\\n' > .artifact-proof/npm/consumer.cts`,
    "          ./node_modules/.bin/tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022 .artifact-proof/npm/consumer.mts .artifact-proof/npm/consumer.cts",
    `          .artifact-proof/npm/node_modules/.bin/${npmBin} --help`,
    `          (cd .artifact-proof/npm && node --input-type=module --eval 'import * as mcp from ${JSON.stringify(`${npmName}/mcp`)}; if(typeof mcp.callTool!==\"function\") throw new Error(\"MCP callTool missing\")')`,
    `          node ${npmPackageDir}/quickstart.mjs --check`,
    "          node tests/smoke.mjs",
    "      - name: Build Python artifacts twice and prove exact contents",
    "        run: |",
    "          mkdir -p release/pypi .artifact-proof/repro/pypi",
    "          export SOURCE_DATE_EPOCH=315532800",
    "          python -m build --wheel --sdist --outdir release/pypi",
    "          python -m build --wheel --sdist --outdir .artifact-proof/repro/pypi",
    "          python -c 'import glob,json,tarfile,zipfile; m=json.load(open(\"release-manifest.json\")); w=glob.glob(\"release/pypi/*.whl\"); s=glob.glob(\"release/pypi/*.tar.gz\"); assert len(w)==len(s)==1; assert sorted(zipfile.ZipFile(w[0]).namelist())==sorted(m[\"python\"][\"wheelFiles\"]); assert sorted(tarfile.open(s[0]).getnames())==sorted(m[\"python\"][\"sdistFiles\"])'",
    "          cmp release/pypi/*.whl .artifact-proof/repro/pypi/*.whl",
    "          cmp release/pypi/*.tar.gz .artifact-proof/repro/pypi/*.tar.gz",
    "      - name: Prove fresh wheel, py.typed, Pyright, Python quickstarts, and smoke tests",
    "        run: |",
    "          python -m venv .artifact-proof/python",
    "          .artifact-proof/python/bin/python -m pip install --disable-pip-version-check release/pypi/*.whl",
    `          .artifact-proof/python/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/\"py.typed\").is_file()'`,
    "          pyright_status=0",
    `          VIRTUAL_ENV="$PWD/.artifact-proof/python" PATH="$PWD/.artifact-proof/python/bin:$PATH" npx --no-install pyright --pythonpath .artifact-proof/python/bin/python --verifytypes ${pythonImport} --ignoreexternal --outputjson > .artifact-proof/pyright.json || pyright_status=$?`,
    "          if [ \"$pyright_status\" -gt 1 ]; then exit \"$pyright_status\"; fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright.json\",\"utf8\")); const s=p.typeCompleteness?.completenessScore; if(p.summary?.errorCount!==0 || s!==1) throw new Error(`Pyright package-owned completeness gate failed: ${String(s)}`)'",
    "          VIRTUAL_ENV=\"$PWD/.artifact-proof/python\" PATH=\"$PWD/.artifact-proof/python/bin:$PATH\" npx --no-install pyright --pythonpath .artifact-proof/python/bin/python tests/typecheck.py --outputjson > .artifact-proof/pyright-consumer.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-consumer.json\",\"utf8\")); const s=p.summary; if(!(s?.filesAnalyzed>=1) || s?.errorCount!==0 || s?.warningCount!==0 || s?.informationCount!==0) throw new Error(\"strict installed wheel consumer was not checked cleanly\")'",
    "          .artifact-proof/python/bin/python quickstart.py --check",
    "          .artifact-proof/python/bin/python quickstart_async.py --check",
    "          .artifact-proof/python/bin/python tests/smoke.py",
    "          python -m venv .artifact-proof/python-sdist",
    "          .artifact-proof/python-sdist/bin/python -m pip install --disable-pip-version-check release/pypi/*.tar.gz",
    `          .artifact-proof/python-sdist/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/\"py.typed\").is_file()'`,
    "          pyright_sdist_status=0",
    `          VIRTUAL_ENV="$PWD/.artifact-proof/python-sdist" PATH="$PWD/.artifact-proof/python-sdist/bin:$PATH" npx --no-install pyright --pythonpath .artifact-proof/python-sdist/bin/python --verifytypes ${pythonImport} --ignoreexternal --outputjson > .artifact-proof/pyright-sdist.json || pyright_sdist_status=$?`,
    "          if [ \"$pyright_sdist_status\" -gt 1 ]; then exit \"$pyright_sdist_status\"; fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-sdist.json\",\"utf8\")); const s=p.typeCompleteness?.completenessScore; if(p.summary?.errorCount!==0 || s!==1) throw new Error(`sdist Pyright package-owned completeness gate failed: ${String(s)}`)'",
    "          VIRTUAL_ENV=\"$PWD/.artifact-proof/python-sdist\" PATH=\"$PWD/.artifact-proof/python-sdist/bin:$PATH\" npx --no-install pyright --pythonpath .artifact-proof/python-sdist/bin/python tests/typecheck.py --outputjson > .artifact-proof/pyright-consumer-sdist.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-consumer-sdist.json\",\"utf8\")); const s=p.summary; if(!(s?.filesAnalyzed>=1) || s?.errorCount!==0 || s?.warningCount!==0 || s?.informationCount!==0) throw new Error(\"strict installed sdist consumer was not checked cleanly\")'",
    "      - name: Record artifact digests",
    "        run: cd release && find npm pypi -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS",
    "      - name: Upload commit-addressed artifacts",
    `        uses: ${ACTION.uploadArtifact}`,
    "        with:",
    `          name: ${artifact}`,
    "          path: release/",
    "          if-no-files-found: error",
    "          retention-days: 7",
    "",
    "  node-runtime:",
    "    name: Node runtime ${{ matrix.node }}",
    "    needs: build",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: read",
    "    strategy:",
    "      fail-fast: false",
    "      matrix:",
    `        node: ${JSON.stringify(nodeRuntimes)}`,
    "    steps:",
    `      - uses: ${ACTION.setupNode}`,
    "        with:",
    "          node-version: ${{ matrix.node }}",
    "          package-manager-cache: false",
    `      - uses: ${ACTION.downloadArtifact}`,
    "        with:",
    `          name: ${artifact}`,
    "          path: release",
    "      - name: Verify downloaded artifact digests",
    "        run: cd release && sha256sum --check SHA256SUMS",
    "      - name: Verify the exact npm artifact on this runtime",
    "        run: |",
    "          mkdir -p .runtime-proof/node",
    "          npm install --ignore-scripts --no-audit --no-fund --prefix .runtime-proof/node ./release/npm/*.tgz",
    `          (cd .runtime-proof/node && node --input-type=module --eval 'import * as sdk from ${JSON.stringify(npmName)}; if(!Object.keys(sdk).length) throw new Error("no ESM exports")')`,
    `          (cd .runtime-proof/node && node --eval 'const sdk=require(${JSON.stringify(npmName)}); if(!Object.keys(sdk).length) throw new Error("no CommonJS exports")')`,
    `          .runtime-proof/node/node_modules/.bin/${npmBin} --help`,
    `          (cd .runtime-proof/node && node --input-type=module --eval 'import * as mcp from ${JSON.stringify(`${npmName}/mcp`)}; if(typeof mcp.callTool!=="function") throw new Error("MCP callTool missing")')`,
    `          node .runtime-proof/node/node_modules/${npmName}/quickstart.mjs --check`,
    `          node .runtime-proof/node/node_modules/${npmName}/tests/smoke.mjs`,
    "",
    "  python-runtime:",
    "    name: Python runtime ${{ matrix.python }}",
    "    needs: build",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: read",
    "    strategy:",
    "      fail-fast: false",
    "      matrix:",
    `        python: ${JSON.stringify(pythonRuntimes)}`,
    "    steps:",
    `      - uses: ${ACTION.setupPython}`,
    "        with:",
    "          python-version: ${{ matrix.python }}",
    `      - uses: ${ACTION.downloadArtifact}`,
    "        with:",
    `          name: ${artifact}`,
    "          path: release",
    "      - name: Verify downloaded artifact digests",
    "        run: cd release && sha256sum --check SHA256SUMS",
    "      - name: Verify the exact wheel and sdist on this runtime",
    "        run: |",
    "          mkdir -p .runtime-proof/source",
    "          tar -xzf release/pypi/*.tar.gz -C .runtime-proof/source",
    "          source_root=\"$(find .runtime-proof/source -mindepth 1 -maxdepth 1 -type d -print -quit)\"",
    "          test -n \"$source_root\"",
    "          python -m venv .runtime-proof/python-wheel",
    "          .runtime-proof/python-wheel/bin/python -m pip install --disable-pip-version-check release/pypi/*.whl",
    `          .runtime-proof/python-wheel/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/"py.typed").is_file()'`,
    "          .runtime-proof/python-wheel/bin/python \"$source_root/quickstart.py\" --check",
    "          .runtime-proof/python-wheel/bin/python \"$source_root/quickstart_async.py\" --check",
    "          .runtime-proof/python-wheel/bin/python \"$source_root/tests/smoke.py\"",
    "          python -m venv .runtime-proof/python-sdist",
    "          .runtime-proof/python-sdist/bin/python -m pip install --disable-pip-version-check release/pypi/*.tar.gz",
    `          .runtime-proof/python-sdist/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/"py.typed").is_file()'`,
    "          .runtime-proof/python-sdist/bin/python \"$source_root/quickstart.py\" --check",
    "          .runtime-proof/python-sdist/bin/python \"$source_root/quickstart_async.py\" --check",
    "          .runtime-proof/python-sdist/bin/python \"$source_root/tests/smoke.py\"",
    "",
    ...lineIf(publishNpm, [
      "  npm-publish:",
      "    if: github.ref_type == 'tag'",
      "    needs: [build, node-runtime, python-runtime]",
      "    runs-on: ubuntu-latest",
      "    environment: npm",
      "    permissions:",
      "      contents: read",
      "      id-token: write",
      "    steps:",
      `      - uses: ${ACTION.setupNode}`,
      "        with:",
      `          node-version: ${JSON.stringify(node)}`,
      "          registry-url: https://registry.npmjs.org",
      "          package-manager-cache: false",
      `      - uses: ${ACTION.downloadArtifact}`,
      "        with:",
      `          name: ${artifact}`,
      "          path: release",
      "      - name: Publish the proved npm tarball with trusted publishing",
      `        run: npm publish \"$(find release/npm -maxdepth 1 -name '*.tgz' -print -quit)\"${npmAccess ? ` --access ${npmAccess}` : ""}`,
      "",
    ]),
    ...lineIf(publishPypi, [
      "  pypi-publish:",
      "    if: github.ref_type == 'tag'",
      "    needs: [build, node-runtime, python-runtime]",
      "    runs-on: ubuntu-latest",
      "    environment:",
      "      name: pypi",
      `      url: https://pypi.org/p/${publish.pypi?.distribution ?? ""}`,
      "    permissions:",
      "      contents: read",
      "      id-token: write",
      "    steps:",
      `      - uses: ${ACTION.downloadArtifact}`,
      "        with:",
      `          name: ${artifact}`,
      "          path: release",
      "      - name: Publish the proved Python distributions with trusted publishing",
      `        uses: ${ACTION.publishPypi}`,
      "        with:",
      "          packages-dir: release/pypi/",
      "",
    ]),
  ].join("\n");
}
