/**
 * Kit files with no API content (design-pr8 2.12, SEC-08): SECURITY.md, sbom.cdx.json (CycloneDX 1.5 of the kit's
 * declared dependencies), ci/requirements-build.txt (the Python build toolchain, pinned and hashed) and
 * package-lock.json (the fixed TypeScript dev toolchain, from a template). Pure: everything comes from the model,
 * the inputs and the files the emitters already rendered.
 *
 * The two templates below were made with public registry reads, never by hand:
 *   DEV_LOCK_PACKAGES: npm install --package-lock-only for the devDependencies src/package-artifacts.ts writes
 *     (@types/node 24.13.3, pyright 1.1.411, typescript 5.9.3), npm 11.19.0, 2026-12-01.
 *   BUILD_REQUIREMENTS: uv pip compile --universal --python-version 3.9 --generate-hashes over build==1.3.0 and
 *     hatchling==1.27.0 (the backend every kit's pyproject.toml names), uv 0.11.26, 2026-12-01.
 * When a pin moves in package-artifacts.ts, rerun the command and replace the template in the same commit;
 * test/kit-hygiene.test.ts fails while they disagree.
 */
import { createHash } from "node:crypto";
import type { ClientModel } from "../client/model.js";
import type { GenerationInputs } from "./inputs.js";

/** The lockfile entries of the fixed dev toolchain, without the root entry (it carries the kit's own name and version). */
export const DEV_LOCK_PACKAGES: Readonly<Record<string, { readonly version: string; readonly resolved: string; readonly integrity: string } & Readonly<Record<string, unknown>>>> = {
  "node_modules/@types/node": {
    "version": "24.13.3",
    "resolved": "https://registry.npmjs.org/@types/node/-/node-24.13.3.tgz",
    "integrity": "sha512-Dh8vAsV36ig5wa9OX4pXvMc9D3Veibfw2wix0CUwYODLD8nkj9UsLjASr49nPg+2eKzxhBV+v7L8pXvT4e639Q==",
    "dev": true,
    "license": "MIT",
    "dependencies": {
      "undici-types": "~7.18.0"
    }
  },
  "node_modules/fsevents": {
    "version": "2.3.3",
    "resolved": "https://registry.npmjs.org/fsevents/-/fsevents-2.3.3.tgz",
    "integrity": "sha512-5xoDfX+fL7faATnagmWPpbFtwh/R77WmMMqqHGS65C3vvB0YHrgF+B1YmZ3441tMj5n63k0212XNoJwzlhffQw==",
    "dev": true,
    "hasInstallScript": true,
    "license": "MIT",
    "optional": true,
    "os": [
      "darwin"
    ],
    "engines": {
      "node": "^8.16.0 || ^10.6.0 || >=11.0.0"
    }
  },
  "node_modules/pyright": {
    "version": "1.1.411",
    "resolved": "https://registry.npmjs.org/pyright/-/pyright-1.1.411.tgz",
    "integrity": "sha512-03S/vmS5lF1S/tVbKc2WNXCMq8JWCwta/qIYjj1jvqbQhoy+N3NgBzHTSmUlbYD6DJwqQ5XHf108QujoqeURvw==",
    "dev": true,
    "license": "MIT",
    "bin": {
      "pyright": "index.js",
      "pyright-langserver": "langserver.index.js"
    },
    "engines": {
      "node": ">=14.0.0"
    },
    "optionalDependencies": {
      "fsevents": "~2.3.3"
    }
  },
  "node_modules/typescript": {
    "version": "5.9.3",
    "resolved": "https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz",
    "integrity": "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==",
    "dev": true,
    "license": "Apache-2.0",
    "bin": {
      "tsc": "bin/tsc",
      "tsserver": "bin/tsserver"
    },
    "engines": {
      "node": ">=14.17"
    }
  },
  "node_modules/undici-types": {
    "version": "7.18.2",
    "resolved": "https://registry.npmjs.org/undici-types/-/undici-types-7.18.2.tgz",
    "integrity": "sha512-AsuCzffGHJybSaRrmr5eHr81mwJU3kjw6M+uprWvCXiNeN9SOGwQ3Jn8jb8m3Z6izVgknn1R0FTCEAP2QrLY/w==",
    "dev": true,
    "license": "MIT"
  }
};

/** The Python build toolchain, every file hashed (pip install --require-hashes -r ci/requirements-build.txt). */
export const BUILD_REQUIREMENTS = "build==1.3.0 \\\n    --hash=sha256:698edd0ea270bde950f53aed21f3a0135672206f3911e0176261a31e0e07b397 \\\n    --hash=sha256:7145f0b5061ba90a1500d60bd1b13ca0a8a4cebdd0cc16ed8adf1c0e739f43b4\ncolorama==0.4.6 ; os_name == 'nt' \\\n    --hash=sha256:08695f5cb7ed6e0531a20572697297273c47b8cae5a63ffc6d6ed5c201be6e44 \\\n    --hash=sha256:4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6\nhatchling==1.27.0 \\\n    --hash=sha256:971c296d9819abb3811112fc52c7a9751c8d381898f36533bb16f9791e941fd6 \\\n    --hash=sha256:d3a2f3567c4f926ea39849cdf924c7e99e6686c9c8e288ae1037c8fa2a5d937b\nimportlib-metadata==8.7.1 ; python_full_version < '3.10' \\\n    --hash=sha256:49fef1ae6440c182052f407c8d34a68f72efc36db9ca90dc0113398f2fdde8bb \\\n    --hash=sha256:5a1f80bf1daa489495071efbb095d75a634cf28a8bc299581244063b53176151\nimportlib-metadata==9.0.1 ; python_full_version >= '3.10' and python_full_version < '3.10.2' \\\n    --hash=sha256:ab830580bc0ef3db61ce8fae716389e5462b67e033018bab6d8f80ef17172f99 \\\n    --hash=sha256:bba5600596a7e21f3eef53281cf28d6a5195634d2f2b78ff9501a3272c6eaab0\npackaging==26.3 ; python_full_version < '3.10' \\\n    --hash=sha256:94edc256424af38762eb31306eed28beb9f0efc50a8837492c9d6fd6004aed79 \\\n    --hash=sha256:d7193f7c8e4e93f444fde0262bf90af30e16fa0ad0ad44cb553c87339b23cd1c\npackaging==26.4 ; python_full_version >= '3.10' \\\n    --hash=sha256:81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2 \\\n    --hash=sha256:c4b671c41ddb9bf26e543c37723610d28fb6bf7affc4da17cf048d419d2c062a\npathspec==1.1.1 \\\n    --hash=sha256:17db5ecd524104a120e173814c90367a96a98d07c45b2e10c2f3919fff91bf5a \\\n    --hash=sha256:a00ce642f577bf7f473932318056212bc4f8bfdf53128c78bbd5af0b9b20b189\npluggy==1.6.0 ; python_full_version < '3.10' \\\n    --hash=sha256:7dcc130b76258d33b90f61b658791dede3486c3e6bfb003ee5c9bfb396dd22f3 \\\n    --hash=sha256:e920276dd6813095e9377c0bc5566d94c932c33b27a3e3945d8389c374dd4746\npluggy==1.7.0 ; python_full_version >= '3.10' \\\n    --hash=sha256:7dd7b0d8832ba3cb632c306926ded123429211b83641b35dc5c41ad2d34f9bec \\\n    --hash=sha256:d1eaa46ebb595891b860ab086b4d09c8588af65ebd4361b8e8f4bb8920b90ba8\npyproject-hooks==1.3.3 \\\n    --hash=sha256:5fc53fdac9f7bd63fbcdc868fb5f90b4784d78a53a3d3388cd738b807441a20b \\\n    --hash=sha256:defda19b854fa0d3bd4f76ea4ddcba8abd7dcfcdd585a6690ade050744fc5f43\ntomli==2.5.0 ; python_full_version < '3.11' \\\n    --hash=sha256:069435bd5480429b98c5e5afb02ab21c219b6f0064680671c6dc0d46817346ea \\\n    --hash=sha256:0dc598040da8d42cf20f0be588ed7004f46db12a0ac6c32e03a59dccedaaadcd \\\n    --hash=sha256:1245a6638fc4bb0a60af38a7d45413db34a13842027c77597c712c998c62fdf0 \\\n    --hash=sha256:19b0dd8749f4ea2f112c5fcfb3c5248390c899d7e2e173f1d91abee1fa0ff391 \\\n    --hash=sha256:1f4a40d03fb9f63424f0979855bdeaf44dd7696b8d59501822c10ed30ba532df \\\n    --hash=sha256:20aa36de8f2cf87237143bc1fa1aae8d6612c09118f4da21c6a684db5dd1f6f9 \\\n    --hash=sha256:21e4cae4114aba25aa0d4f85cdf486d290fb35c0954d7bba536248da64d43066 \\\n    --hash=sha256:22185fad8a1e622f064e78008018a0dd3323550dcb479cb7a1d296888d74024f \\\n    --hash=sha256:2419c2a189551987b59d80e63ec355671283336f41c6b9b89462df679c7d0c57 \\\n    --hash=sha256:264507556cd8b8c8e7c6ee037cdf443a463f03f4c958e57195e3d369711b8ff6 \\\n    --hash=sha256:32a7b79ac57a2e83670ce329ccf675798bc5a2094783a63676866b70503f2e2b \\\n    --hash=sha256:3f89d10c1ff6a38d992c27fc8a4816af71a909e08a40ec66934240b1e74347c3 \\\n    --hash=sha256:463b16086865b97facd8d0b3fb4cb7c544e3f58d2a69dc3113d6db9653fdb043 \\\n    --hash=sha256:49096930c8d886c9bbdab62d2d0d17ce823ddeea522309a190b36245d5b49e01 \\\n    --hash=sha256:521345fd1f19d45b8df87657aaa38b6f2ca3800059fadf428e7ebf479a383646 \\\n    --hash=sha256:57b1c3b01fab802e2899bc3d168dca320e14165e2fd9fd584760fb4ca5826859 \\\n    --hash=sha256:5d8bac3d603c97e6854424e5b2b5b741bdbde387e09f162fb0446812b4a8362b \\\n    --hash=sha256:610b27d99f28ec5f191c7064a48f3ddb179a1fe6ca73d571483ae859f57b605e \\\n    --hash=sha256:61ea1ebe1e55a34ea8199cc8dbff398d35027b82271c8ac4802fd3a1fd5b1bcc \\\n    --hash=sha256:62fc1bc8eb03e3a9cadfca713d65614ed8e09d974a283295ffe3a831976b4dc5 \\\n    --hash=sha256:6664b7ae7af7294256c53960a6103077f4914cec8ff98479c352f622c6f6b2f0 \\\n    --hash=sha256:667e521b37a6c5ccaa044202c235b530f90177ffe2cd4a64ecc213c7dd535feb \\\n    --hash=sha256:69491c143d2fe063046e0301e62a810bed338fa4d1ce0fd870c27dc1e09b0d84 \\\n    --hash=sha256:6cf74416bdc94ae458b14e37286c1073081850ac8459a00d0c5efef5d44294c6 \\\n    --hash=sha256:6e95c7614e705bfe2b04b27aa124adec59752d15813df37e2156747cab3a006b \\\n    --hash=sha256:6f041843c4d3a37245c0c056fd955b186bf8b1fb85690cbe40b81230891dc34b \\\n    --hash=sha256:752e8b1aa6a4367ef8bf6a1a1e005540f7ed055ba36d7193796812ca5404eb52 \\\n    --hash=sha256:75dbcde8751b0a960aa3de173aa5e894d590755c6d7758b7e774c06f1dc3cbdd \\\n    --hash=sha256:7ac2027d37c3afbdf4bdd377f2676f6f1d2122a5be1f1137b49dced590b37e75 \\\n    --hash=sha256:7ad1ea345759240d6463efa0ed1c704402752e49aa21476620738d74d72d8aa1 \\\n    --hash=sha256:86665cee9c4835b7a7f1e8ec2c719b5258d4dc782887aded5a8ae7352a96843b \\\n    --hash=sha256:8ff3a2ca028c7eee0c777f9a092038d0a594a9fa04e215f929a22c329e2cb142 \\\n    --hash=sha256:91294a9fb94a75542f6e46e4a2ae709bd8d9b51134098cae5cf3bea5478b6d03 \\\n    --hash=sha256:943276cf269e0071948d9ff697159c1735e623c1151d88abb09b74659ef0cbea \\\n    --hash=sha256:96243987194634bd411066ce40c952e108f86af04db533ecd8ac3ff2a85b1885 \\\n    --hash=sha256:984012f71908165449a951de2050d52f276bfe3aa5d5f570f63ddad814370374 \\\n    --hash=sha256:9b03d7dc168353b4132965bde20feceabaa470e570c6f59660dfae59b1f9eeb3 \\\n    --hash=sha256:9dbb18c1cfb2f6517942fc9314437f66aa06d94436ffb1f06102ef3572f35276 \\\n    --hash=sha256:9ebf8d19b17bd0daeb7b7dec81a946a439b753942fd0210d6e96c532249eea6b \\\n    --hash=sha256:a525685c2f97da40762b8695eb7aa0af4c8344ca1905c73e4e29cb04d34607dc \\\n    --hash=sha256:abdbf6313b8d9efe157edeb7ab6eae4de064b1300ad31abf73755154b30abe68 \\\n    --hash=sha256:b69564772b5c8f22ea5f498dff08cfa825045b4d4c4400529000bdf818aa3b2a \\\n    --hash=sha256:b8ade5023067f99fe72b88accd30d0ea05a158e9e32a11f124e731ea9695313f \\\n    --hash=sha256:bbaefc84548d754be821bba7c4141c4787dda182f9e77f2f87b71213529efa7b \\\n    --hash=sha256:bd05de8c1698f8413dd7d869492693a0bf2211543b787ac78cd5e7536af1a6d7 \\\n    --hash=sha256:bf0b5e8e0f68ebb494356e577c06c139161efd8d3b9050f93b39b7c26cc54ff0 \\\n    --hash=sha256:c414be4ed9d3cac80c42e348fa5a956117d1a48227f48026e31f59cb4a7671eb \\\n    --hash=sha256:c47300f9bf791808f77d82747691c4bb09cb14bdf3060cca99b42cdc4361d5a7 \\\n    --hash=sha256:c4dc1c1781f2f716de763d1e9a7b34c6a894e167e291c7c5d16c72f7a9538545 \\\n    --hash=sha256:c804ae44fe7b4bab5da295e4f980a1ff04670bca9d23fe0a4e887e08ebd741a8 \\\n    --hash=sha256:cfac177ebd6236003846ea339981f71457cb6eb748f23381eb257e45092e3980 \\\n    --hash=sha256:d2ba24db8a9376921b5e87b4762b9adb0f3f1deaea68f2b8b0bb2c11efb9c3e7 \\\n    --hash=sha256:d3182ee2d887e507bd67319a0a61105d1dd33facc111329559a233b772c1a105 \\\n    --hash=sha256:d747252933c8a65ef6bd8da0fbb7ce28a90eb6119d8cd00772cd528aa07b68d5 \\\n    --hash=sha256:d7e369fd63331746182360977b1892bfc215476a30d61612d732425311639f56 \\\n    --hash=sha256:e12bbcd32897272fb05929110362ae9ff4c1b9bb26bd9e971e71dcd3275b4c3d \\\n    --hash=sha256:e7ad033e27a516a233bea839cdb77b80146facb3b4f40bf02cd0cac165cdd5c2 \\\n    --hash=sha256:e9e15b4a6c7dd6b85b5fbab29488a73f1f70de516942308daa266bf0e0aeb0d4 \\\n    --hash=sha256:ed53f7e89bb04f6d9e8e7799112360b0c4d5cbff067de0814c98c37c39b920f7 \\\n    --hash=sha256:eff8babca5a7999bc137acbc7482a8b7e17ffca5075ab41f5d770ab408c7bfef \\\n    --hash=sha256:f15e3e0b835a6d68b10c86bf80a3149780498d6911c93c3ffd1861d19f9200f1 \\\n    --hash=sha256:f3fcbc57b1791fa6cbe5d8434179d51de12be1a4811469529f47f6e7487a2571 \\\n    --hash=sha256:f4b653094e18f9031102d3a1da5c729c8f222d85225b18037dac621695e46e1a \\\n    --hash=sha256:f79203b3965b4000e91808aaa7c040206093f2b8bf86f455982f2274c9ccf442 \\\n    --hash=sha256:fd4dc129784e0c5335bd4e61dfcc4487499a013419e655cf2da1d091b7e0efdc\ntrove-classifiers==2026.9.21.13 \\\n    --hash=sha256:0a9ebc8d4e2f3e8a22848c5258033035bec17a3012ac3fea16dbaa764489eb71 \\\n    --hash=sha256:8b1ff4f9c191b1040b71c37f1e445ab99732911e3cd91de52838453a854d7a17\nzipp==3.23.1 ; python_full_version < '3.10' \\\n    --hash=sha256:0b3596c50a5c700c9cb40ba8d86d9f2cc4807e9bedb06bcdf7fac85633e444dc \\\n    --hash=sha256:32120e378d32cd9714ad503c1d024619063ec28aad2248dc6672ad13edfa5110\nzipp==4.1.2 ; python_full_version >= '3.10' and python_full_version < '3.10.2' \\\n    --hash=sha256:b30cb6cd253122169c47de245ca24a86bac2a5d3802ba15bf7ba6414eb9e144d \\\n    --hash=sha256:cf474b90b07ea932637e17c6b9479de2b2882900b0d311bdaf4f5c000a15a97f\n";

export const HYGIENE_FILES = ["SECURITY.md", "sbom.cdx.json", "ci/requirements-build.txt", "package-lock.json"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * info.contact of the spec, read without a YAML parser: the yaml package reads process.env while it parses, and
 * generateKit reads no environment. JSON is parsed; YAML is read line by line (info:, then contact:, then email: or url:).
 */
export function specContact(text: string): Record<string, unknown> {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const raw = JSON.parse(trimmed) as unknown;
      const info = isRecord(raw) ? raw.info : undefined;
      return isRecord(info) && isRecord(info.contact) ? info.contact : {};
    } catch {
      return {};
    }
  }
  const lines = text.split(/\r?\n/);
  const out: Record<string, unknown> = {};
  let infoIndent: number | undefined;
  let contactIndent: number | undefined;
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const key = /^\s*([A-Za-z_$][\w$-]*):\s*(.*)$/.exec(line);
    if (infoIndent === undefined) {
      if (indent === 0 && key?.[1] === "info") infoIndent = 0;
      continue;
    }
    if (indent <= infoIndent) break;
    if (contactIndent === undefined) {
      if (key?.[1] === "contact") contactIndent = indent;
      continue;
    }
    if (indent <= contactIndent) break;
    const value = key?.[2]?.replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
    if (key && value) out[key[1]!] = value;
  }
  return out;
}

/** Where a vulnerability is reported: GitHub private advisories of publish.repository, else the spec's info.contact. */
export function securityContact(inputs: GenerationInputs): { line: string; contact?: string } {
  const repository = inputs.client.identity.publish?.repository?.replace(/^git\+/, "").replace(/\.git$/, "").replace(/\/+$/, "");
  if (repository && /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(repository)) {
    const url = `${repository}/security/advisories/new`;
    return { line: `Report it privately through GitHub: ${url}`, contact: url };
  }
  const contact = specContact(inputs.spec.text);
  const email = typeof contact.email === "string" && /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(contact.email) ? contact.email : undefined;
  if (email) return { line: `Report it privately by email to ${email} (the contact the API's spec names).`, contact: email };
  const url = typeof contact.url === "string" && /^https:\/\//.test(contact.url) ? contact.url : undefined;
  if (url) return { line: `Report it privately through ${url} (the contact the API's spec names).`, contact: url };
  if (repository) return { line: `Report it privately to the maintainers of ${repository}; do not open a public issue.` };
  return { line: "Report it privately to the API owner's security contact; do not open a public issue. Set publish.repository in lockstep.yaml and this file names GitHub's private advisory form." };
}

function securityMd(model: ClientModel, inputs: GenerationInputs): string {
  const { line } = securityContact(inputs);
  const packages = model.identity.packages;
  return [
    `# Security policy`,
    "",
    `This kit holds the ${model.identity.product} SDKs, CLI and MCP server: npm \`${packages.npm}\`, PyPI \`${packages.pypi}\`, Go \`${packages.goModule}\`.`,
    "",
    "## Reporting a vulnerability",
    "",
    line,
    "Include the package, the version, and the smallest call that shows the problem. Do not include real credentials.",
    "",
    "## Supported versions",
    "",
    `Only the latest release (${model.identity.version}) gets fixes. A fix ships as a new release generated from the same spec.`,
    "",
    "## What the kit does to stay safe",
    "",
    "- Credentials come from the environment variable the README names, never from a file in the kit or from argv.",
    "- package-lock.json pins the TypeScript dev toolchain; ci/requirements-build.txt pins and hashes the Python build toolchain.",
    "- sbom.cdx.json lists every declared dependency; the release workflow attaches it to each release.",
    "- Releases are built once from the committed kit and published with trusted publishing (OIDC), with no long-lived token.",
    "",
  ].join("\n");
}

function packageLock(model: ClientModel, emitted: Readonly<Record<string, string>>): string | undefined {
  const pkg = emitted["package.json"] ? (JSON.parse(emitted["package.json"]) as { name?: string; version?: string; devDependencies?: Record<string, string>; dependencies?: Record<string, string> }) : undefined;
  if (!pkg) return undefined;
  const dev = pkg.devDependencies ?? {};
  // The template holds the fixed toolchain only. A kit whose package.json declares anything else gets no lockfile
  // rather than one that does not match it (npm ci would refuse it).
  for (const [name, version] of Object.entries(dev)) if (DEV_LOCK_PACKAGES[`node_modules/${name}`]?.version !== version) return undefined;
  if (pkg.dependencies && Object.keys(pkg.dependencies).length) return undefined;
  const lock = {
    name: pkg.name ?? model.identity.packages.npm,
    version: pkg.version ?? model.identity.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: pkg.name ?? model.identity.packages.npm, version: pkg.version ?? model.identity.version, devDependencies: dev },
      ...DEV_LOCK_PACKAGES,
    },
  };
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** The dependencies pyproject.toml declares: name and the version range as written. */
export function pythonDependencies(pyproject: string): Array<{ name: string; range: string }> {
  const block = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(pyproject)?.[1] ?? "";
  return [...block.matchAll(/"([A-Za-z0-9_.-]+)\s*([^"]*)"/g)].map((match) => ({ name: (match[1] ?? "").toLowerCase(), range: (match[2] ?? "").trim() }));
}

/** The require lines of go.mod. */
export function goRequires(gomod: string): Array<{ path: string; version: string }> {
  const lines = [...gomod.matchAll(/^\s*require\s+([^\s(]+)\s+(\S+)/gm), ...[...(/^require\s*\(([\s\S]*?)\)/m.exec(gomod)?.[1] ?? "").matchAll(/^\s*(\S+)\s+(\S+)/gm)]];
  return lines.map((match) => ({ path: match[1] ?? "", version: match[2] ?? "" })).filter((row) => row.path && !row.path.startsWith("//"));
}

function npmPurl(name: string, version: string): string {
  return `pkg:npm/${name.startsWith("@") ? `%40${name.slice(1)}` : name}@${version}`;
}

/** CycloneDX 1.5, deterministic: no timestamp, the serial number derived from the content. */
function sbom(model: ClientModel, emitted: Readonly<Record<string, string>>): string {
  const identity = model.identity;
  const components: Array<Record<string, unknown>> = [];
  for (const [path, entry] of Object.entries(DEV_LOCK_PACKAGES)) {
    const name = path.slice("node_modules/".length);
    const [, sha512] = /^sha512-(.+)$/.exec(entry.integrity) ?? [];
    components.push({
      type: "library",
      "bom-ref": npmPurl(name, entry.version),
      name,
      version: entry.version,
      scope: entry.optional === true ? "optional" : "excluded",
      purl: npmPurl(name, entry.version),
      ...(sha512 ? { hashes: [{ alg: "SHA-512", content: Buffer.from(sha512, "base64").toString("hex") }] } : {}),
      externalReferences: [{ type: "distribution", url: entry.resolved }],
      properties: [{ name: "lockstep:role", value: "typescript dev toolchain (package-lock.json)" }],
    });
  }
  const pyproject = emitted["pyproject.toml"];
  if (pyproject) {
    for (const dep of pythonDependencies(pyproject)) {
      components.push({
        type: "library",
        "bom-ref": `pkg:pypi/${dep.name}`,
        name: dep.name,
        ...(dep.range ? { version: dep.range } : {}),
        scope: "required",
        purl: `pkg:pypi/${dep.name}`,
        properties: [{ name: "lockstep:role", value: `python runtime dependency of ${identity.packages.pypi}, a range resolved at install` }],
      });
    }
  }
  const gomod = emitted["go/go.mod"];
  if (gomod) {
    for (const dep of goRequires(gomod)) {
      components.push({ type: "library", "bom-ref": `pkg:golang/${dep.path}@${dep.version}`, name: dep.path, version: dep.version, scope: "required", purl: `pkg:golang/${dep.path}@${dep.version}` });
    }
  }
  components.sort((a, b) => String(a["bom-ref"]).localeCompare(String(b["bom-ref"])));
  const subject = {
    type: "library",
    "bom-ref": npmPurl(identity.packages.npm, identity.version),
    name: identity.packages.npm,
    version: identity.version,
    purl: npmPurl(identity.packages.npm, identity.version),
    properties: [
      { name: "lockstep:pypi", value: `${identity.packages.pypi}==${identity.version}` },
      { name: "lockstep:go", value: identity.packages.goModule },
    ],
  };
  const body = { components, dependencies: [{ ref: subject["bom-ref"], dependsOn: components.filter((row) => row.scope === "required").map((row) => row["bom-ref"]) }] };
  const digest = createHash("sha256").update(JSON.stringify({ subject, body })).digest("hex");
  const serial = `urn:uuid:${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${((Number.parseInt(digest.slice(16, 17), 16) & 3) | 8).toString(16)}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const document = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: serial,
    version: 1,
    metadata: { tools: { components: [{ type: "application", name: "lockstep", description: "kit generator" }] }, component: subject },
    ...body,
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * The hygiene files of a kit. `emitted` is what the emitters rendered (package.json, pyproject.toml, go/go.mod are
 * read from it, so the SBOM and the lockfile name exactly what the kit declares). A file whose source is absent is
 * left out.
 */
export function hygieneFiles(model: ClientModel, inputs: GenerationInputs, emitted: Readonly<Record<string, string>> = {}): Record<string, string> {
  const files: Record<string, string> = {
    "SECURITY.md": securityMd(model, inputs),
    "sbom.cdx.json": sbom(model, emitted),
    "ci/requirements-build.txt": `# The Python build toolchain of this kit's release workflow, pinned and hashed.\n# pip install --require-hashes -r ci/requirements-build.txt, then python -m build --no-isolation.\n${BUILD_REQUIREMENTS}`,
  };
  const lock = packageLock(model, emitted);
  if (lock) files["package-lock.json"] = lock;
  return files;
}
