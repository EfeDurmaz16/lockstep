# Security

Tokens live in the environment. The default name is `LOCKSTEP_TOKEN`. Override it with `api.tokenEnv` in `lockstep.yaml`.

Never put a token in:

- `lockstep.yaml`, an audit config, or a scenario file (Lockstep exits 2 when it finds one)
- the command line
- reports
- traces
- HTML
- screenshots
- fixtures
- git

`lockstep audit` redacts known secret keys before it writes the audit folder. Harbor's fixture token must not appear in that folder.

`diff --observe --base-url` does not send `LOCKSTEP_TOKEN` unless `--token-env` or `--token-stdin` names a token.

Live observe does not POST.

If a report, log, or commit would show a credential, stop and redact.

## What Lockstep reads and what it passes on

Lockstep reads its environment once, at the start, through an allowlist. The same allowlist is what every process it starts (a generated SDK under test, `git`, `npm`, `pip`, Python, Go) inherits.

- Allowed: `PATH`, `HOME`, `USER`, the shell and terminal names, temp folders, locale (`LANG`, `LC_*`), proxy and CA settings, the Go, uv and Python paths, the GitHub Actions names, `GITHUB_TOKEN` and `GH_TOKEN`, every `LOCKSTEP_*` name, `INIT_CWD` (the folder `pnpm lockstep` was typed in), and the Windows system names a child needs to start.
- Also allowed: the variable `api.tokenEnv` names in `lockstep.yaml` (and `tokenEnv` in the file given with `--config`), and each name given with `--pass-env <NAME>`.
- Never allowed, from any source: names that make a child load code or config the user did not name. `NODE_OPTIONS`, `NODE_PATH`, `PYTHONPATH`, `PYTHONSTARTUP`, `PYTHONHOME`, `PYTHONINSPECT`, `GOFLAGS`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `DYLD_*`, `BASH_ENV`, `ENV`, `PERL5OPT`, `RUBYOPT`, `RUBYLIB`, `JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_CONFIG_*`, `GIT_EXEC_PATH`, `GIT_ASKPASS`, `SSH_ASKPASS`, `npm_config_*`, `NPM_CONFIG_*`, `PIP_*`, `UV_INDEX*`, `UV_EXTRA_INDEX_URL`.

`lockstep --explain-env` prints the allowed and the dropped names. It never prints a value.

## Changed on purpose (2026-11-18)

1. `.env` and `.env.local` are no longer read. `--env-file <path>` reads one file, strictly: a line without `=` is an error, so a bare token line is never promoted to `LOCKSTEP_TOKEN`. `LOCKSTEP_DISABLE_ENV_FILE` has no effect on the `lockstep` command any more (it only switched the old loader off).
2. `--token <value>` exits 2. Use `--token-env <NAME>` or `--token-stdin`. Commands that read a token from `--token` still get it, in memory only.
3. A token written into `lockstep.yaml`, the `--config` file, or a scenario file either one names exits 2 with the file and line. The keys are `token`, `apiKey`, `api_key`, `password` and `secret`; a `${NAME}` reference and `tokenEnv` are fine, and request bodies in scenarios are not read as config. `help`, `--version` and `init` still run.
4. Environment variables outside the allowlist are not visible to Lockstep or to its children. `--pass-env <NAME>` adds one. `--explain-env` lists what was dropped.
5. A URL on a private address needs `--allow-private-hosts`. Link-local addresses (169.254/16, fe80::/10) and cloud metadata addresses (169.254.169.254, 169.254.170.2, 100.100.100.200, fd00:ec2::254) are always refused, and so are IPv6 forms that carry an IPv4 address that is not public (`[::ffff:127.0.0.1]`, NAT64, 6to4), `0.0.0.0`, `::`, multicast and reserved ranges. Loopback (`localhost`, `127.0.0.0/8`, `[::1]`) keeps working when the URL you gave is loopback; a public URL that redirects to loopback is refused. Each refusal prints one line, `lockstep: refused <url>: <reason>`.
6. `POLAR_ACCESS_TOKEN` is no longer copied into `LOCKSTEP_TOKEN`.

Also: a token sent over plain http to a host that is not loopback exits 2 before any request. A redirect to another origin drops the `Authorization`, `Proxy-Authorization` and `Cookie` headers and every header that holds a registered token. `GITHUB_TOKEN`, `GH_TOKEN` and `LOCKSTEP_GITHUB_TOKEN` are bound to `https://api.github.com`, or to `GITHUB_API_URL` when it comes from the GitHub Actions runner (never from an env file).

## Fetched sources

`routes` and `fleet` read `npm:`, `pypi:` and `github:` sources through one workspace under `--cache-dir` (default `~/.cache/lockstep`):

- A run writes at most 2 GiB there. One download is capped at 200 MiB, one unpacked archive at 500 MiB, one clone at 300 MiB, one clone or archive at 200,000 files; a clone has 3 minutes.
- Archives are unpacked by Lockstep itself, with the caps checked while the bytes are written. Symlinks, hard links, devices and paths that leave the target are skipped and listed.
- `git` runs with no system or global config, a scratch `HOME`, prompts off, LFS off, hooks off, submodules off, and only `https` (plain `http` to loopback in tests). A credential helper you configured cannot clone a private repository on your behalf.
- A second run reuses a finished clone or archive by commit or content hash.

## What is not closed yet

Legacy code still reads `process.env` and calls the global `fetch` in about 45 files (`src/runtime/ambient-allowlist.json` names each one, its count and the PR that removes it; the list only shrinks). Two process-wide guards cover them: `process.env` is cut down to the allowlist, and the global `fetch` follows the address and redirect rules above. That guard checks a host name before the request and the request resolves it again, so a name that answers public first and private second is not stopped there; the network module new code uses (`src/runtime/net.ts`) connects to the address it checked. Child processes started by legacy code get the allowlisted environment but no timeout or output cap of their own.
