# DX references

What to steal is ergonomics only. Do not clone brands, copy, or match their product.

Sources read on 2026-08-20: Blume README, `packages/blume/package.json`, `bin/blume.mjs`, `src/cli/index.ts`, plus the READMEs of every repo listed below.

## Blume

Repo: https://github.com/haydenbleasel/blume  
Package: `blume` on npm. Docs: https://useblume.dev

**Product.** A folder of Markdown or MDX is a docs site. `npx blume init`, then `blume dev` / `blume build`. No Astro or Tailwind setup. Config is opt-in, one file at a time (`blume.config.ts`, `meta.ts`). `blume eject` turns the hidden generated Astro app into something you own.

**CLI.** Built with [citty](https://github.com/unjs/citty). Commands: `init`, `dev`, `build`, `preview`, `add`, `sync`, `eject`, `check`, `validate`, `doctor`, `audit`, `eval`, `translate`, `version`. `eval` asks an agent questions that it may answer only from the docs. `doctor` diagnoses config and content. `validate` checks links. Errors go through one internal-error reporter, not a raw stack.

**Packaging.** `bin.blume` is `bin/blume.mjs`. The launcher prefers `dist/cli/index.js` (Node). If that file is missing, it loads TypeScript source (Bun). Published files: `dist`, `src`, `bin`, `docs`, `skills`. Node `>=22.12`. Optional peer deps for Notion, Algolia, adapters. Host adapters (Vercel, Netlify, Cloudflare) are inferred. Skills ship in the package so an agent can scaffold and maintain the site.

**Taste.** Zero config is the default, not a marketing line. Hidden generated tree (`.blume/`) until eject. Type-safe `defineConfig`. Agent-native extras (`llms.txt`, MCP, Copy as Markdown) sit next to human docs. Fast static HTML first. The CLI table in the README is the product surface.

### Steal from Blume

- Default path needs no config file.
- `doctor` / `check` / `validate` as first-class commands, not afterthoughts.
- `eval`: generate a client, then answer questions using only that client.
- Ship agent skills next to the CLI.
- Hidden generated output, with an explicit eject.
- One error contract. No uncaught exception dumps.
- Detect the package manager. Do not lecture about one.
- State the runtime floor (`Node 22.12+`) and keep it.
- Optional peers so the core install stays small.

## Other repos (15+)

### 1. [charmbracelet/vhs](https://github.com/charmbracelet/vhs)

Tape files are a tiny DSL (`Type`, `Enter`, `Sleep`, `Set Width`). `vhs new`, `vhs record`, `vhs publish`. Docker image includes `ttyd` and `ffmpeg`. CI action keeps GIFs honest. ASCII output doubles as a golden-file test.

**Steal:** a `.tape`-like fixture language for "here is what a good generate + call looks like." Record once, replay in CI.

### 2. [charmbracelet/huh](https://github.com/charmbracelet/huh)

Forms as grouped fields. `TitleFunc` / `OptionsFunc` recompute from earlier answers. Accessible mode drops the TUI for screen readers. Same `Form` is a Bubble Tea model.

**Steal:** `lockstep init` as a real form (auth, language, output dir), with an accessible fallback. Dynamic fields when the spec has several security schemes.

### 3. [charmbracelet/gum](https://github.com/charmbracelet/gum)

The same prompts as shell verbs: `gum choose`, `gum input`, `gum confirm`, `gum spin`. Flags and `GUM_*` env vars. Scripts compose them.

**Steal:** every interactive prompt also exists as a flag and an env var so CI never needs a TTY.

### 4. [spf13/cobra](https://github.com/spf13/cobra)

`APPNAME VERB NOUN --FLAG`. Nested commands, POSIX flags, "did you mean", generated help, man pages, shell completion. `cobra-cli` scaffolds the app.

**Steal:** generated `--help` and completions for the Lockstep CLI and for any CLI Lockstep emits. Suggest the nearest command on typo.

### 5. [cloudflare/workers-sdk](https://github.com/cloudflare/workers-sdk) (`wrangler`)

`npx wrangler init -y`. Config is `wrangler.jsonc` with a JSON Schema. `dev` and `deploy` are the two verbs people remember. Node support policy is written down (Current / Active / Maintenance).

**Steal:** one happy path (`init` then `dev` / `generate`). Schema-backed config. State engine versions you actually support.

### 6. [cli/cli](https://github.com/cli/cli) (`gh`)

GitHub as a standalone tool, not a `git` proxy. `gh skill install` ships an agent skill. Releases are attested. Docs live at `cli.github.com/manual`.

**Steal:** resource-shaped commands (`lockstep spec fetch`, `lockstep client generate`). Ship a skill that teaches agents to run Lockstep. Prove binaries.

### 7. [stripe/stripe-cli](https://github.com/stripe/stripe-cli)

`stripe login`, `listen`, `trigger`, `logs tail`, `events resend`, plus resource CRUD. npm, Homebrew, apt, yum, WinGet, Scoop, Docker. `stripe [command] help`. Live mode needs extra ceremony (password store); test mode does not.

**Steal:** a login that writes a local credential. A `listen`-shaped way to replay webhooks against a generated client. Test mode should work with zero extra setup.

### 8. [Kiln-AI/Kiln](https://github.com/Kiln-AI/Kiln)

Desktop app for the whole team. MIT library (`pip install kiln-ai`) for engineers. Same project files. Git-native sync for people who do not know Git. Core works offline. Paid extras are opt-in.

**Steal:** GUI-optional, library-first. Generated artifacts should be usable from a notebook without the CLI. Do not require an account for the core path.

### 9. [stainless-api/stainless-api-cli](https://github.com/stainless-api/stainless-api-cli) (`stl`)

Stainless-generated CLI. Resource commands, `--format` (`json`, `yaml`, `pretty`, `explore`), `--transform` with GJSON, `@file` for uploads, workspace file so you stop repeating `--project`. Global `--debug` shows HTTP.

**Steal:** output formats and a transform flag on anything Lockstep prints. `@file` for specs. A workspace file that remembers the last spec and language.

### 10. [openai/openai-python](https://github.com/openai/openai-python) (Stainless output sample)

Generated from `openai/openai-openapi`. Sync and async clients with the same shape. List methods are auto-paginating iterators; you can still call `.has_next_page()` / `.get_next_page()`. Streaming is `for event in stream`. TypedDict nested params. README leads with a working call, not architecture.

**Steal:** pagination as `for item in client.x.list()`, not `page=2`. Sync and async twins. README snippet that compiles. Never make the user thread cursors unless they ask.

### 11. [hey-api/openapi-ts](https://github.com/hey-api/openapi-ts)

"OpenAPI codegen that just works." Plugins for fetch, Axios, Zod, TanStack Query. Node 22+. Accepts any spec. Separate `spec-types` package.

**Steal:** plugin slots (HTTP client, validator, hooks) instead of a hard-coded fetch wrapper. Keep the core generator small.

### 12. [orval-labs/orval](https://github.com/orval-labs/orval)

One tool, many clients (React Query, SWR, Angular, Hono, Zod, MCP). Playground. Docker image for old Node. Snapshot tests of generated samples. `orval.config.ts`. Honest note: do not send AI slop in PRs.

**Steal:** a playground that pastes a spec and shows output. Snapshot the corpus. Config as TypeScript. Official container when the local runtime is old.

### 13. [astral-sh/uv](https://github.com/astral-sh/uv)

One binary replaces a pile of Python tools. `uv init`, `uv add`, `uv run`. `uvx` for one-shot tools. `uv self update`. `uv help`. pip-compatible escape hatch. Pronunciation and styling written down.

**Steal:** `lockstepx` / `lockstep run` for one-shot generate-and-call. Self-update. A familiar escape hatch (`--raw` OpenAPI, or emit plain `openapi-generator` if someone insists).

### 14. [sqlc-dev/sqlc](https://github.com/sqlc-dev/sqlc)

You write SQL. sqlc emits typed functions. Playground at `play.sqlc.dev`. Languages via plugins.

**Steal:** the mental model: the spec (or annotated operations) is the source of truth. Generated code is boring on purpose. A playground.

### 15. [casey/just](https://github.com/casey/just)

`justfile` recipes. `just RECIPE`. Clearer than Make because it is a runner, not a build system. README is also a book.

**Steal:** `lockstep` as the verb people type daily. A generated `justfile` (or npm scripts) with `generate`, `test`, `doctor` so the repo documents itself.

### 16. [unjs/citty](https://github.com/unjs/citty)

What Blume uses. `defineCommand`, lazy subcommands, `--help` / `--version` for free, kebab and camelCase args, `--no-` booleans, plugins.

**Steal:** lazy-load language backends. Do not import the Python emitter when the user asked for TypeScript.

## Cross-cutting steal list

| Move | From |
| --- | --- |
| Zero-config default, config opt-in | Blume, wrangler |
| `doctor` + `eval` | Blume |
| Agent skill in the package | Blume, `gh` |
| Interactive form = flags = env | gum, huh |
| Completions, man, "did you mean" | cobra |
| `login` / local creds, test mode first | stripe-cli |
| Auto-pagination iterators | Stainless / openai-python |
| `--format` and `--transform` | stainless-api-cli |
| `@file` for specs and bodies | stainless-api-cli |
| Workspace remembers last spec | stainless-api-cli |
| Plugins for HTTP client and types | hey-api, orval |
| Playground + corpus snapshots | orval, sqlc |
| Tape / golden CLI recordings | vhs |
| Self-update, one-shot runner | uv |
| Hidden generate + eject | Blume |
| README starts with a working call | openai-python, Blume, wrangler |

## Do not steal

- Their names, hex palettes, or mascots.
- Stainless's closed config dialect. Lockstep should eat public OpenAPI.
- A desktop app (Kiln). Stay CLI + library.
- Wrangler's Cloudflare-only runtime story.
- Orval's whole client matrix on day one. Ship one excellent client, then plugins.
