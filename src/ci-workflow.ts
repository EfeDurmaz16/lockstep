import type { PublishConfig } from "./project.js";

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
  pythonVersion?: string;
  defaultBranch?: string;
  /** Preserved kit source the sampled conformance job regenerates from. */
  source?: "openapi.yaml" | "schema.graphql";
}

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

  const node = options.nodeVersion ?? "24";
  const python = options.pythonVersion ?? "3.13";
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
    "      - uses: actions/checkout@v7",
    "      - uses: actions/setup-node@v7",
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
    "      - uses: actions/checkout@v7",
    "        with:",
    "          fetch-depth: 0",
    "      - uses: actions/setup-node@v7",
    "        with:",
    `          node-version: ${JSON.stringify(node)}`,
    "          package-manager-cache: false",
    "      - uses: actions/setup-python@v6",
    "        with:",
    `          python-version: ${JSON.stringify(python)}`,
    "      - name: Install credential-free proof tools",
    "        run: |",
    "          npm install --ignore-scripts --no-audit --no-fund",
    "          python -m pip install --disable-pip-version-check build==1.3.0",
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
    `          VIRTUAL_ENV="$PWD/.artifact-proof/python" PATH="$PWD/.artifact-proof/python/bin:$PATH" npx --no-install pyright --pythonpath .artifact-proof/python/bin/python --verifytypes ${pythonImport} --outputjson > .artifact-proof/pyright.json || pyright_status=$?`,
    "          if [ \"$pyright_status\" -gt 1 ]; then exit \"$pyright_status\"; fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright.json\",\"utf8\")); const s=p.typeCompleteness?.completenessScore; if(p.summary?.errorCount!==0 || typeof s!==\"number\" || s<0.75) throw new Error(`Pyright completeness gate failed: ${String(s)}`)'",
    "          .artifact-proof/python/bin/python quickstart.py --check",
    "          .artifact-proof/python/bin/python quickstart_async.py --check",
    "          .artifact-proof/python/bin/python tests/smoke.py",
    "          python -m venv .artifact-proof/python-sdist",
    "          .artifact-proof/python-sdist/bin/python -m pip install --disable-pip-version-check release/pypi/*.tar.gz",
    `          .artifact-proof/python-sdist/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/\"py.typed\").is_file()'`,
    "          pyright_sdist_status=0",
    `          VIRTUAL_ENV="$PWD/.artifact-proof/python-sdist" PATH="$PWD/.artifact-proof/python-sdist/bin:$PATH" npx --no-install pyright --pythonpath .artifact-proof/python-sdist/bin/python --verifytypes ${pythonImport} --outputjson > .artifact-proof/pyright-sdist.json || pyright_sdist_status=$?`,
    "          if [ \"$pyright_sdist_status\" -gt 1 ]; then exit \"$pyright_sdist_status\"; fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-sdist.json\",\"utf8\")); const s=p.typeCompleteness?.completenessScore; if(p.summary?.errorCount!==0 || typeof s!==\"number\" || s<0.75) throw new Error(`sdist Pyright completeness gate failed: ${String(s)}`)'",
    "      - name: Record artifact digests",
    "        run: cd release && find npm pypi -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS",
    "      - name: Upload commit-addressed artifacts",
    "        uses: actions/upload-artifact@v7",
    "        with:",
    `          name: ${artifact}`,
    "          path: release/",
    "          if-no-files-found: error",
    "          retention-days: 7",
    "",
    ...lineIf(publishNpm, [
      "  npm-publish:",
      "    if: github.ref_type == 'tag'",
      "    needs: build",
      "    runs-on: ubuntu-latest",
      "    environment: npm",
      "    permissions:",
      "      contents: read",
      "      id-token: write",
      "    steps:",
      "      - uses: actions/setup-node@v7",
      "        with:",
      `          node-version: ${JSON.stringify(node)}`,
      "          registry-url: https://registry.npmjs.org",
      "          package-manager-cache: false",
      "      - uses: actions/download-artifact@v7",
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
      "    needs: build",
      "    runs-on: ubuntu-latest",
      "    environment:",
      "      name: pypi",
      `      url: https://pypi.org/p/${publish.pypi?.distribution ?? ""}`,
      "    permissions:",
      "      contents: read",
      "      id-token: write",
      "    steps:",
      "      - uses: actions/download-artifact@v7",
      "        with:",
      `          name: ${artifact}`,
      "          path: release",
      "      - name: Publish the proved Python distributions with trusted publishing",
      "        uses: pypa/gh-action-pypi-publish@release/v1",
      "        with:",
      "          packages-dir: release/pypi/",
      "",
    ]),
  ].join("\n");
}
