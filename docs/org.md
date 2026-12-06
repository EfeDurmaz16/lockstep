# lockstep org

`lockstep org` takes a company and returns facts about what it ships for developers: its SDKs, CLIs and MCP servers, found from public data, with two links behind every fact. It needs no spec, no account and no full clone. With `--depth judged` it also reads what each of them sends and says where they differ (see "The judged tier" below).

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
| An org name | `jotform` | The name is a GitHub organization, or a personal account whose profile names `<name>.com` or `<name>.io`. Otherwise the domain door runs on `<name>.com`, then `<name>.io`. `brevo` and `fly` are personal accounts of other people, so those names go through the domain door. An organization with two public repositories or fewer (GitHub's `postmark` holds one) also takes the login that two or more registries lead to: the packages named exactly like the organization on npm, PyPI, RubyGems and NuGet are asked for their source repository, and GitHub's redirect of a moved repository is followed (`postmark` gets `ActiveCampaign`). One registry alone is not enough, because a package name is free to take (npm's `gitlab` is a community client) |
| A domain | `brevo.com` | The home page and `/llms.txt` are read, then `developers.<domain>` and `docs.<domain>`. The login the pages link most must name the domain in its profile, or own a repository whose homepage is on the domain |
| A package | `npm:postmark`, `pypi:dwollav2`, `maven:com.brevo:brevo`, `gem:`, `composer:`, `nuget:`, `go:` | The registry entry names the source repository; its owner is the login |
| A docs URL | `https://api.jotform.com/docs` | The page and up to 5 pages on the same site whose link text says SDK, library, client or tool |

`--also <login>` adds a login the doors did not find (repeat it for more). There is no hand-kept table of company logins.

## What is read

- The repository listing of each login, through the GitHub REST API (one call per 100 repositories).
- For each likely surface (at most 80, ranked by name, topics, description and last push): the file tree and a few files, from `raw.githubusercontent.com` or a blobless partial clone. Nothing is built and nothing is run. A name made only of the company's name, language words and role words (`sentry-cli`, `api-client-go`, `supabase-js`) ranks first, so a run that spends its 600 raw reads reads those before the rest. A description counts that calls the repository a library or a CLI; "Python library" and "CLI" count only when the description also names the company.
- A repository is an SDK when a generator marker says so, or it has a package manifest, a listing score of 3 or more and a sign of an SDK: a role word (sdk, client, api) in its name, a topic or its description, a name that is the company's (or an SDK word) plus a language word and nothing else (`cronofy-ruby`, `posthog-python`, `server-sdk-kotlin`, and `datadogpy`, where a company name of four or more letters is joined to the language word; a repository named only `go` counts when its package names the company), or a homepage in a libraries or SDKs section of a docs site. It is a CLI when its README runs the bin, or when the listing calls it the company's CLI (`cli` in the name or a topic, "command line" in the description, and the company's name there or a repository named only `cli`) and it builds a bin or a Go main; in a monorepo the bin may sit in a package in a folder when the bin is the company's name (`vercel`'s `packages/cli`), and that part is the CLI. A published oclif plugin (a `package.json` whose `oclif` block names commands and that has no bin of its own, `salesforcecli/plugin-api`) is a CLI too: it adds commands to the company's CLI. A name that says it shows, teaches or documents something (demo, sample, example, cookbook, playground, course, docs) gets no listing rule and no MCP rule, and a package under an example, tutorial or test folder is not a part. In a monorepo with no published package at its root (a root manifest the registries do not list is the workspace's), every package is a part in its own folder, the primary one too. A root Gradle build that names no artifact, or a parent POM, is one SDK built from modules, not a monorepo: its primary module's package stays on the root surface. When such a monorepo is not itself a surface (`netlify/build`), only the packages whose own name or folder says sdk or client, a bin whose package or folder says cli, or an MCP dependency are read as surfaces, outside test and example folders.
- Package manifests (`package.json`, `pyproject.toml`, `go.mod`, `pom.xml`, `build.gradle`, `composer.json`, `*.gemspec`, `*.csproj` and their neighbours), to find the published package. A file the commit's tree does not list is not read at all.
- The registries: deps.dev first, then npm, PyPI, the Go module proxy, Maven Central, RubyGems, NuGet and Packagist directly. "Not published" is said only when two sources agree. When deps.dev names no source repository, the registry's own metadata is asked for it. A Maven version's publish time is the Last-Modified of its POM on repo1 (deps.dev's date can be a day later). A NuGet default with no publish time is checked against NuGet's registration index, which says which versions are listed: an unlisted placeholder such as `999.9.9.9` is never the default.
- A surface with no package manifest in its folder is "not published" only when deps.dev also ties no package to its repository (see "Release state and not published" below).
- Answer keys: files a generated SDK ships that list its endpoints or name the spec it was built from (`.stats.yml`, `api.md`, `.speakeasy/gen.lock`, `kiota-lock.json`, an embedded OpenAPI file, a README endpoint table, `reference.md`, a version header).
- Git tags and the commits after the tag of the published version, to count code commits since the release. The walk follows the whole commit graph (a throwaway blobless clone, then the graph with no trees), so a branch that started before the tag and was merged after it is counted in full. It lists at most 200 commits; a longer history is stated as "at least N" among the newest 200.

## What is not read

- No source code is read for call sites. An operation an SDK does not list in its answer key may still be callable through it.
- No private repository, no account page, nothing behind a login.
- Forks, empty repositories and repositories that look like examples, plugins, Terraform providers or websites are left out, each with the reason. Leaving a repository out says nothing about it.
- GitLab, Bitbucket and self-hosted git are not read. crates.io, CocoaPods, SwiftPM, pub.dev and Hex are not read; those surfaces appear without a package.
- No lock file is read: a dependency range is reported by its lowest allowed version, not by what an install resolves today.
- The live API is not called unless `--probe` is given. Without `--depth artifacts` no repository is cloned in full.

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

A comparison the rules will not make is written under "What was not compared, and why": two SDKs built by different generators, answer keys that cover different parts of the API, paths under different prefixes, a package that could not be matched, a registry that gave no clear answer, a run that stopped early. A fact held back by a show rule (a release younger than a year, a weaker fact on a pair that already has a stronger one) stays in the JSON with `shown: false` and the reason in `hiddenBecause`.

## What a fact needs before it is shown

Every rule first checks when it will not compare. A refusal is a row under "What was not compared, and why", never a fact. Then a fact is shown only when its show rule holds, both of its links are https links a reader can open, and no stronger fact already covers the same pair of surfaces.

| Kind | Compared when | Not compared, or held back, when |
| --- | --- | --- |
| API version differs | Two or more surfaces of one API family state an API version in the same scope (the API named above the version, when a repository ships several), all in one form: all dates with the same number of parts, all numbers, or all `v<number>` | The forms differ (`71` and `2025-10`, or a month and a day); a surface states two different versions in one scope (it is left out); only one surface states a version |
| Generator inputs differ | Two or more surfaces built by the same generator state a spec hash, a spec version or an endpoint count in the same kind of file (`gen.lock` with `gen.lock`, `.stats.yml` with `.stats.yml`), inside one scope. Endpoint counts are compared only between surfaces that state no spec hash. `v2.1` and `2.1` are the same version | The generators differ; the values come from different kinds of file (a `gen.lock` checksum and a `workflow.lock` digest hash different things); a surface's own files disagree about the value (it is left out) |
| Operations one answer key lists and another does not | Two surfaces of one family list operations, built by the same generator or both read from an embedded OpenAPI file (YAML explicit keys, `? /path`, are read too). Paths are compared by shape, after the prefix every operation of that side shares (`/v1`) is taken off; the sentence groups them under their first segment with that prefix (`/api/v2`) | More than half of one side is missing from the other, or both sides miss much of each other (different parts of the API); the prefixes differ and taking them off moves the count by more than a fifth. Only the gaps of the surface with the most operations, among the surfaces it was compared with, are shown |
| Time and commits since the last release | The surface has a published package. Shown when the default version is 365 days old or more and the repository is not archived, or when 5 or more commits that change code (not only `.md` files, images, `docs/`, `.github/`, `LICENSE`, `CHANGELOG` or `examples/`) follow the release tag and the oldest of them is 90 days old or more. The tag is the one that names the package (`name@1.2.3`, `name/v1.2.3`, `dir/v1.2.3`) before one that names only the version (`v1.2.3`, `1.2.3`, `rel-1.2.3`, `release-1.2.3`) | No tag for the default version was found (then only the age rule can show it); in a repository that publishes more than one package, a tag that names only the version is not taken as this package's release (it may be another package's), and the sentence says so; held back: the default version names another repository as its source, the registry names no source repository (or one not on GitHub), or a version that orders above the default was published after it (the default is then not the last release; a Go pseudo-version is not a release), or the default version is itself a Go pseudo-version (a commit, not a tagged release, so no release date is stated) |
| Version in the repository and on the registry | The version in the package manifest on the default branch and the registry's default version both parse and differ. PyPI versions compare by PEP 440 (`2.19.4-3` and `2.19.4.post3` are one version). The sentence names the file the version was read from (`gradle.properties` when a Gradle build reads it there) | The registry's default is a prerelease (nothing is said). A Gradle build that sets its version from code has no declared version. Held back: the repository is ahead but holds a prerelease or `0.0.0`, release-please owns the version, or the registry lists the repository's version (only its default is older); the registry is ahead but the manifest holds a `0.0.0` placeholder, or semantic-release (which never writes the released version back) runs the releases; the default version names another repository as its source, or the registry names no source repository |
| Package points to a repository that answers 404 | A published version (the default one, and the newest prerelease) names a GitHub repository other than the surface's own, that page answers 404 to a reader who is not signed in, and `git ls-remote` cannot find it either. One fact per package and repository | Only one of the two holds: the registry answer is then "unknown" for it |
| Archived or deprecated, still installable | The repository is archived, or its description says deprecated, or a line in the first 40 of its README says the SDK, library or project itself is deprecated, archived, retired, superseded or no longer supported ("The Asana Ruby SDK is no longer supported"), or is a deprecation heading; and the registry's default version carries no deprecation mark | A README line about something else is not read as the SDK's deprecation (an old Ruby or Python version, an API key, one event type). The registry already marks it deprecated (nothing is said); held back: the default version names another repository as its source, or the registry names no source repository. The quote is the line, or the part of it that says it when the rest holds a judgment word; never a word the line does not hold |
| A CLI or MCP server and the company's own SDK version | A CLI or MCP server declares a dependency on the package of one of the org's SDKs, and the lowest version the range allows is older than that SDK's default version. Shown when the major version differs, or when the lowest allowed version was published 180 days or more before the default version | The same major version inside 180 days (held back); a range that admits the default version (`^2.31.0` with 2.79.0: a fresh install gets the default, held back); a range with no lowest version (`*`, `workspace:*`, a git or file reference) |
| The live API answers with a deprecation signal | The probe sent a GET and the answer had a Deprecation header (any value but `false`), a Sunset header, a Link with rel `deprecation`, `sunset` or `successor-version`, or a 400, 404 or 410 whose body says deprecated, sunset, no longer supported or available, removed, retired or discontinued | Any other answer. A route listed only in a local `--docs` folder has no link a reader can open, so its fact is held back |

Of facts about the same pair of surfaces, an API version fact is stronger than a generator input fact, which is stronger than an operation list fact. The weaker one is held back. A fact's fingerprint holds no version and no date, so it keeps its identity when the versions move.

A part of a monorepo (a package in its own folder) takes the generator whose marker sits in its folder, when the repository's main generator has none there, with that generator's confidence and version. Its provenance follows that generator too (vendor-generated or first-party), unless the repository is archived, deprecated or not under the company's login. Two parts built by different generators are then not compared with each other.

Every sentence the report prints lives in `src/org/report/wording.ts`, and a test fails if one holds a judgment word (stale, broken, bug, wrong, outdated, neglected, abandoned, bad, poor, fail). Text read from outside (a README line, a repository description, an error, a probe answer) is quoted only when it passes the same check; otherwise the sentence points to the JSON, which keeps the text as it was read. Names (repositories, packages, files, versions, URLs) are shown as they are.

## Release state and "not published"

Each surface gets a release state: released with no code commit since, unreleased code changes, not published, or unknown.

- A package manifest names a package that every registry source answers "not found" for: not published only when nothing else says the repository's code is published. One source alone is not enough. The state stays unknown when the folder also holds a manifest of a registry Lockstep does not read (a Swift package whose `package.json` serves its dev tooling), when the manifest has no entry point and no runtime dependency (dev tooling, not the package), when the registry lists a package under the repository's own name that names this repository as its source (`knocklabs/knock-php` on Packagist, while `composer.json` says `knocklabs/knockphp`), and when deps.dev ties a package to the repository or gives no answer.
- No package manifest in the surface's folder: not published only when deps.dev also ties no package to the repository; the report gives both reasons. When deps.dev gives no answer or names a package, the state stays unknown.
- A folder that holds a manifest of a registry Lockstep does not read (`Package.swift`, a podspec, `Cargo.toml`, `pubspec.yaml`, `mix.exs`, `build.sbt`, `project.clj`, `deps.edn`, a `.cabal` file): unknown.
- A manifest whose coordinates cannot be read statically (a Gradle group set in code): unknown, never "not published". A Gradle group or version is read only where it sets the project: the top level of the build file, or an `allprojects` or `subprojects` block. A `group = "verification"` inside a task block is the task's group, not the Maven group. The root of a multi-project Gradle build (its settings include subprojects, it configures them and declares no dependencies of its own) is an aggregator: unknown, never "not published".
- A package published from a folder below the surface's own (a .NET project in its own folder under the repository root, a Gradle subproject under a `-root` project): unknown, not "not published", even when the surface's own manifest names a package the registries do not have.
- Folders named as examples or demos (`ExampleApp`, `examples-composer`, `demo`) hold no package manifest Lockstep reads.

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
- Routes come from, in order: a spec in the org, the SDKs' answer keys, `--docs <url|folder>`, and with `--depth artifacts` the GET routes read from SDK source on a clone (at most 3 SDKs of a family with no spec and no answer key that lists operations; each clone counts in the run's `clones`). Routes with no path parameter go first, then routes with one, filled with `1`.
- `--depth artifacts` does nothing else, so `lockstep org` refuses it without `--probe` (exit 2).
- The base URL is `--api-base-url`, else the first server of a spec in the org, else an `https://api.<domain>` origin that the READMEs of at least two surfaces name. When there is none, the report says so and nothing is sent.

Only a deprecation answer becomes a fact. A 401, 403 or 404 is kept in the JSON and not shown.

## Tokens and the 60-an-hour limit

Without a token GitHub allows 60 REST calls an hour from one address; one org takes about 15 to 45. `lockstep org` uses the first of `LOCKSTEP_GITHUB_TOKEN`, `GITHUB_TOKEN` and `GH_TOKEN` that is set, or the variable named by `--github-token-env <NAME>`. A token with no scopes is enough: every call is a public read. The token is sent only to `api.github.com`, never to raw file reads, registries, the company's site or the probe. When the limit or the run's own budget runs out, the report is written with what was read, says it is partial, and the command exits 2. `--max-repos <n>` lowers the number of repositories read.

## The cache, snapshots and offline runs

Every answer goes into a fact store under the cache (`--cache-dir`, default `$XDG_CACHE_HOME/lockstep` or `~/.cache/lockstep`), in `facts/`. Answers that name a commit or a version never expire; listings, tags and pages live 24 hours, package answers 6 hours. A second run on the same day reads almost nothing from the network.

- `--record <file.json.gz>` writes everything this run read as one snapshot.
- `--store <file.json.gz>` replays a snapshot with no network and no git (it implies `--offline`); the report is dated when the snapshot was recorded, so two replays give the same bytes. The scan time (and every age in days) is the recorded run's start, as in the live report. The probe never runs offline.
- `--store <dir>` uses another fact store folder; `--offline` reads only what it holds.
- A replay finds the recorded run by the input, the `--also` logins and `--depth`, not by the token or the budget, so anyone can replay a snapshot with the same command.

A run that a rate limit, a budget or the wall clock stopped replays the same way: the snapshot keeps where the run stopped and which repositories it did not read, and the replay leaves out the same ones with the same exit code. An answer the run went on without (a registry, a page or a file that did not answer) is kept for the replay too; a live run never reuses it and asks again.

An offline run that needs an answer the store does not hold exits 2 and names it.

## A repository that cannot be read

One repository that cannot be read stops nothing. It is listed under the repositories left out, with the reason "unreadable" and its error, and the other repositories are still read.

- A refusal by Lockstep's own rules (a file or clone over its cap, an address, redirect or ref name the network rules refuse) is the same on every run. The report says so and is still complete.
- Any other error (a timeout, a reset connection, a 5xx answer, a git transfer that broke off) may not happen on a second run. The report is then partial: `limits.networkErrors` counts those repositories, the header says how many could not be read, and the command exits 2.
- A rate limit or a spent budget still stops the run: the repositories not yet read are listed for the budget.

## The judged tier: `--depth judged`

```bash
pnpm lockstep org acme --depth judged --out report
pnpm lockstep org acme --depth judged --spec openapi.yaml --json
```

The facts above say what two files state. `--depth judged` goes one step further: it reads the requests each SDK, CLI and MCP server sends and says where one of them differs from the reference of its API. It runs the facts depth first, then clones each surface at the commit the inventory read (each clone counts in `limits.clones`), reads it with the one reader `lockstep read` uses, and judges what it read. `lockstep fleet` is the same judgment over sources you name instead of an org (docs/fleet.md).

### The reference

Each API family is judged against one reference, the first of:

1. a spec given with `--spec` (repeatable);
2. a spec found in the org;
3. a spec a judged SDK ships as its answer key (the one with the most operations);
4. the docs, when they list at least 20 operations that cover what the SDKs send;
5. the agreement of at least two judged SDKs (the consensus).

A spec that cannot be read, or is a stub, is listed under "What was tried" and the next one is taken. With no reference, the family is not judged and the report says why.

### Judged, not judged, and absence

A source is judged when the reader read at least 0.8 of its request sites, or the answer key it ships at 0.9 or more. Otherwise it is **not judged**, with a typed reason (the share it read, a GraphQL client, a generic client, an SDK whose calls are built at run time). Nothing is claimed about a source that is not judged, and it is never a pass. An operation is missing from an SDK only with an absence proof; any other gap is "not confirmed absent", never a finding.

### Dispositions

Every candidate finding ends in one of four rows. The JSON keeps all of them.

| Disposition | Meaning |
| --- | --- |
| shown | The finding passed every rule below and is printed |
| fact | A statement two links prove, with no judgment: the fact-basis kinds (release lag, a registry and repository version that differ, a package that points to a repository that answers 404), a finding an owner annotation calls true but intended, and a finding the omission prior calls left out on purpose once it has cleared the evidence check and the show rule (an operation every read SDK of the family lacks counts only when every SDK of the family was read and judged). Printed as a fact row, never counted against anyone |
| hidden | Kept in the JSON with the reason in `hiddenBecause`: the show rule (`kind-not-reliable`), `--min-severity`, a proof test that passed on the published SDK (`contradicted-by-execution`), a member of a root-cause group whose head is shown, the baseline, an owner's `false-positive`, or a side with no file and line (`evidence-incomplete`) |
| not-judged | A source or a family the run could not judge, with its reason |

### The show rule

A finding is shown only when the labeled corpus measured its kind well enough at its evidence class (`src/org/judged/ledger.ts`, the counts in `src/data/precision.json`):

| Shown at | Labels of that kind | Point estimate | Wilson lower bound |
| --- | --- | --- | --- |
| high | 100 or more | 0.95 or more | 0.88 or more |
| medium | 60 or more | none | 0.80 or more |

Labels pool over the evidence class asked for and every weaker one, never a stronger one. When the asked class's own cell holds 20 labels or more and less than 0.8 of them were defects, the kind is hidden there even if the pool passes. A kind that clears only the medium bar is shown at medium.

**Today every finding-basis kind is held back.** `src/data/precision.json` holds no kind that clears either bar, so every finding of the finding basis (the eleven kinds from `endpoint-missing-in-sdk` to `params-differ`) is hidden with `kind-not-reliable`, and the report says how many each kind held back and what it still needs. Fact rows are not affected. A run that shows no finding while the show rule or the evidence check held some back cannot say the surfaces agree: its verdict is `cannot-judge` and it exits 2. The labels arrive with the bench lane, in stick-only commits; this command changes no count.

### Owner annotations: `.lockstep/annotations.yml`

An owner can say a surface is out of scope, a finding is true but intended, or a finding is not true. Lockstep reads `.lockstep/annotations.yml` (or `.yaml`, or `.json`) at the root of each surface repository it judges. An annotation in a surface repository's file is about that surface unless it names another one.

```yaml
version: 1
annotations:
  - reason: internal-endpoint
    operation: "POST /v1/admin/**"
    note: Admin routes are not part of the public SDK.
  - reason: superseded-by
    surface: acme/acme-node-legacy
    supersededBy: acme/acme-node
  - reason: false-positive
    fingerprint: lsf_0123456789abcdef
    expires: 2027-06-30
```

| Reason | What it does |
| --- | --- |
| `not-an-sdk` | The surface is not read (needs `surface`) |
| `superseded-by` | The surface is not read; `supersededBy` names the one that replaces it (needs `surface`) |
| `generic-client` | The surface is a not-judged row with reason `generic-client` (needs `surface`) |
| `intentional`, `internal-endpoint`, `deprecated-endpoint` | The finding is true and not a defect: it becomes a fact row |
| `false-positive` | The finding is not true: it is hidden with `annotation-false-positive` |

Each annotation needs a `surface` (`owner/repo` or `owner/repo#dir`), an `operation` (a key such as `GET /v1/users/{}`, where `*` matches one path segment and `**` the rest) or a `fingerprint` (one exact finding); every selector it names must match. `note` is at most 240 characters and is shown in the report. From the `expires` date on, the annotation no longer applies. An unknown key or reason stops the run with exit 2 and the allowed list.

The org's own `.github` repository is not read for this file yet: the judged run reads only what it clones, and it does not clone `.github`. An annotation does not change the score beyond removing the finding. `--emit-labels <file>` writes every matched annotation as a label row, for the bench lane to import.

### Judged flags

These flags are read only with `--depth judged`; given at another depth, they are refused before any request (exit 2).

| Flag | What it does |
| --- | --- |
| `--spec <file>` | The reference spec (repeatable). Default: a spec found in the org |
| `--prove` | Run each generated failing test against the published SDK, in a container with no network (docs/fix.md) |
| `--baseline <file>` | A `lockstep-baseline.json` whose entries are hidden |
| `--corrections <file>` | The correction log printed under the method (`lockstep.corrections/v1`) |
| `--min-severity high\|medium\|low` | Shown findings under it are hidden (default low) |
| `--show-score` | Print the score in the HTML and the text. It is always in the JSON, never a letter or a band |
| `--emit-labels <file>` | Write the matched owner annotations as label rows |

The sandbox flags (`--sandbox-base-url`, `--sandbox-token-env`) belong to `lockstep fleet`: every SDK of an org run is a clone Lockstep fetched, and a fetched SDK is never run on this machine (decision D4), so an org run could only list each one as not judged.

### Judged output

- Plain stdout: the judged text report. `--json`: the `lockstep.org-report/v2` document, which holds the facts report, the matrix (one row per operation, one column per surface), the findings with their dispositions, the not-judged rows, the checks and the method.
- `--out <dir>`: `report.json` and `report.html` next to `facts.json`, `facts.html` and `inventory.json`, and one `fix/<fingerprint>/` folder per shown finding with a fix plan. `report.html` is one static file, marked private and `noindex`.
- `lockstep fix` and `lockstep dashboard` read `report.json` (docs/fix.md).

No model is called anywhere in the path that makes a finding, a disposition, a score, a sentence or a fix plan.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The report is complete: every repository the run chose was read, or left out by Lockstep's own rules |
| 1 | `--depth judged` only: the report is complete and a shown finding is high or critical |
| 2 | The report is partial (a rate limit, the run's budget or wall clock, a repository a network error kept out); a partial report is still written and the reason is on stderr |
| 2 | Nothing was reported: the input is none of the four doors or names no login, a flag is wrong, a `--github-token-env` name holds no token, or an offline run needed an answer the store does not hold |
| 2 | `--depth judged` only: no family could be judged, no finding is shown while the show rule or the evidence check held some back, or a judged-only flag was given at another depth |

A replay of a partial run exits 2 again, as the recorded run did.

At the facts depth there is no exit 1: a facts report has no pass or fail. A judged run with no shown finding at high exits 0 even when it shows medium or low findings.

Nothing is sent to the company and nothing is published. A report is a file on your machine.
