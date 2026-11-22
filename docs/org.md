# lockstep org

`lockstep org` takes a company and returns facts about what it ships for developers: its SDKs, CLIs and MCP servers, found from public data, with two links behind every fact. It needs no spec, no account and no clone.

```bash
pnpm lockstep org jotform
pnpm lockstep org brevo.com --out report
pnpm lockstep org npm:postmark --json
pnpm lockstep org https://api.jotform.com/docs --probe
```

A fact is a statement you can check by opening two links: "acme 2.0.0 on npm was published on 2024-06-01, 900 days before this scan, and acme/acme-node has 37 commits that change code after tag v2.0.0". It says what two files or two answers state. It does not say which one is right, and it carries no score.

## The four doors

The input can be any of four things. Each one ends at a list of GitHub logins, and the report header says how each login was found.

| Input | Example | How the logins are found |
| --- | --- | --- |
| An org name | `jotform` | The name is a GitHub organization, or a personal account whose profile names `<name>.com` or `<name>.io`. Otherwise the domain door runs on `<name>.com`, then `<name>.io`. `brevo`, `fly` and `postmark` are personal accounts of other people, so those names go through the domain door |
| A domain | `brevo.com` | The home page and `/llms.txt` are read, then `developers.<domain>` and `docs.<domain>`. The login the pages link most must name the domain in its profile, or own a repository whose homepage is on the domain |
| A package | `npm:postmark`, `pypi:dwollav2`, `maven:com.brevo:brevo`, `gem:`, `composer:`, `nuget:`, `go:` | The registry entry names the source repository; its owner is the login |
| A docs URL | `https://api.jotform.com/docs` | The page and up to 5 pages on the same site whose link text says SDK, library, client or tool |

`--also <login>` adds a login the doors did not find (repeat it for more). There is no hand-kept table of company logins.

## What is read

- The repository listing of each login, through the GitHub REST API (one call per 100 repositories).
- For each likely surface (at most 80, ranked by name, topics, description and last push): the file tree and a few files, from `raw.githubusercontent.com` or a blobless partial clone. Nothing is built and nothing is run.
- Package manifests (`package.json`, `pyproject.toml`, `go.mod`, `pom.xml`, `build.gradle`, `composer.json`, `*.gemspec`, `*.csproj` and their neighbours), to find the published package.
- The registries: deps.dev first, then npm, PyPI, the Go module proxy, Maven Central, RubyGems, NuGet and Packagist directly. "Not published" is said only when two sources agree.
- A surface with no package manifest in its folder is "not published" only when deps.dev also ties no package to its repository; the report gives both reasons. When deps.dev gives no answer, names a package, or the folder holds a manifest of a registry Lockstep does not read (`Package.swift`, a podspec, `Cargo.toml`, `pubspec.yaml`, `mix.exs`), the release state stays unknown.
- Answer keys: files a generated SDK ships that list its endpoints or name the spec it was built from (`.stats.yml`, `api.md`, `.speakeasy/gen.lock`, `kiota-lock.json`, an embedded OpenAPI file, a README endpoint table, `reference.md`, a version header).
- Git tags and the commits after the tag of the published version, to count code commits since the release.

## What is not read

- No source code is read for call sites. An operation an SDK does not list in its answer key may still be callable through it.
- No private repository, no account page, nothing behind a login.
- Forks, empty repositories and repositories that look like examples, plugins, Terraform providers or websites are left out, each with the reason. Leaving a repository out says nothing about it.
- GitLab, Bitbucket and self-hosted git are not read. crates.io, CocoaPods, SwiftPM, pub.dev and Hex are not read; those surfaces appear without a package.

## The facts

| Kind | What it states |
| --- | --- |
| API version differs between surfaces | Two SDKs of the same API name different API versions in their answer keys |
| Generator inputs differ between surfaces | Two SDKs built by the same generator record different spec hashes, spec versions or endpoint counts |
| Operations one answer key lists and another does not | One SDK's answer key lists operations another SDK's does not |
| Time and commits since the last release | When the default version was published, and how many code commits followed its tag |
| Version in the repository and on the registry | The manifest on the default branch and the registry's default version differ |
| Package points to a repository that answers 404 | A package version names a source repository that answers 404 to a reader who is not signed in |
| Archived or deprecated, still installable | The repository is archived or its README says deprecated, and the registry has no deprecation mark |
| A CLI or MCP server and the company's own SDK version | A CLI or MCP server declares the company's SDK at a range whose lowest version is older than the SDK's default version |
| The live API answers with a deprecation signal | A GET sent by the probe answered with a Deprecation or Sunset header, a deprecation Link, or a body that says deprecated |

A comparison the rules will not make is written under "What was not compared, and why": two SDKs built by different generators, answer keys that cover different parts of the API, paths under different prefixes, a package that could not be matched, a registry that gave no clear answer, a run that stopped early. A fact held back by a show rule (a release younger than a year, a weaker fact on a pair that already has a stronger one) stays in the JSON with the reason.

Every sentence the report prints lives in `src/org/report/wording.ts`, and a test fails if one holds a judgment word (stale, broken, bug, wrong, outdated, neglected, abandoned, bad, poor, fail).

## Output

- Plain stdout: the text summary.
- `--json`: the `lockstep.org-facts/v1` document on stdout: the inventory, the facts (shown first), what was not compared, the probe result and the fixed notes. Keys are sorted, so one snapshot always gives the same bytes.
- `--out <dir>`: writes `facts.json`, `facts.html` and `inventory.json`. `facts.html` is one static file: no script, no remote asset, one accent color, tables that scroll inside their own box on a phone. The only URLs in it are evidence links.

## The probe

`--probe` sends GET requests to the company's live API to see whether it answers that a route is deprecated. It is off by default.

- GET only, without credentials and without cookies. A token Lockstep holds is never sent.
- At most 25 requests, at least one second apart, 10 seconds each, 64 KiB of body each.
- Redirects are followed only inside the same origin, and only the base URL's host is reached.
- It stops at the first 429 or block page, and at the first request that fails.
- The user agent is `lockstep/<version> (facts probe; GET only)`. `--probe-contact <address>` adds a contact address.
- Routes come from, in order: a spec in the org, the SDKs' answer keys, `--docs <url|folder>`, and with `--depth artifacts` the GET routes read from SDK source on a clone. Routes with no path parameter go first, then routes with one, filled with `1`.
- The base URL is `--api-base-url`, else the first server of a spec in the org, else an `https://api.<domain>` origin that the READMEs of at least two surfaces name. When there is none, the report says so and nothing is sent.

Only a deprecation answer becomes a fact. A 401, 403 or 404 is kept in the JSON and not shown.

## Tokens and the 60-an-hour limit

Without a token GitHub allows 60 REST calls an hour from one address; one org takes about 15 to 45. `lockstep org` uses the first of `LOCKSTEP_GITHUB_TOKEN`, `GITHUB_TOKEN` and `GH_TOKEN` that is set, or the variable named by `--github-token-env <NAME>`. A token with no scopes is enough: every call is a public read. The token is sent only to `api.github.com`, never to raw file reads, registries, the company's site or the probe. When the limit or the run's own budget runs out, the report is written with what was read, says it is partial, and the command exits 2. `--max-repos <n>` lowers the number of repositories read.

## The cache, snapshots and offline runs

Every answer goes into a fact store under the cache (`--cache-dir`, default `$XDG_CACHE_HOME/lockstep` or `~/.cache/lockstep`), in `facts/`. Answers that name a commit or a version never expire; listings, tags and pages live 24 hours, package answers 6 hours. A second run on the same day reads almost nothing from the network.

- `--record <file.json.gz>` writes everything this run read as one snapshot.
- `--store <file.json.gz>` replays a snapshot with no network and no git; the report is dated when the snapshot was recorded, so two replays give the same bytes.
- `--store <dir>` uses another fact store folder; `--offline` reads only what it holds.

A run that a rate limit, a budget or the wall clock stopped replays the same way: the snapshot keeps where the run stopped and which repositories it did not read, and the replay leaves out the same ones with the same exit code. An answer the run went on without (a registry, a page or a file that did not answer) is kept for the replay too; a live run never reuses it and asks again.

An offline run that needs an answer the store does not hold exits 2 and names it.

## A repository that cannot be read

One repository that cannot be read stops nothing. It is listed under the repositories left out, with the reason "unreadable" and its error, and the other repositories are still read.

- A refusal by Lockstep's own rules (a file or clone over its cap, an address, redirect or ref name the network rules refuse) is the same on every run. The report says so and is still complete.
- Any other error (a timeout, a reset connection, a 5xx answer, a git transfer that broke off) may not happen on a second run. The report is then partial: `limits.networkErrors` counts those repositories, the header says how many could not be read, and the command exits 2.
- A rate limit or a spent budget still stops the run: the repositories not yet read are listed for the budget.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The report is complete |
| 2 | The report is partial (rate limit, budget, a repository a network error kept out), the input names nothing, a flag is wrong, or an offline run missed. A partial report is still written |

There is no exit 1: a facts report has no pass or fail.

Nothing is sent to the company and nothing is published. A report is a file on your machine.
