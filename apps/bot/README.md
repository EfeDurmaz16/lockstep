# Lockstep GitHub App

A thin GitHub App that turns "the spec changed" into "every SDK and docs repo checked itself, and the spec commit shows one result". It receives webhooks, looks the event up in a small per-installation config, starts the customer's own Lockstep workflows with `workflow_dispatch`, and reports one combined check run.

It never runs customer code, never clones or reads a repository, never pushes, never publishes. The work happens in the customer's GitHub Actions, on their runners, with their secrets. The App is a router with a scoreboard.

Status: built and tested locally. Not deployed. No App is registered. Registering it is a manual step for the operator (section 6).

## 1. What it does

| Event | Where | What the App does |
| --- | --- | --- |
| `push` to the spec branch that touches a spec path | spec repo | Dispatches every SDK and docs workflow named in the config. Opens the `Lockstep` check on the pushed commit. |
| `pull_request` opened, synchronize, reopened, ready_for_review against the spec branch | spec repo | Dispatches the spec repo's pull request workflow from the spec branch. Opens the `Lockstep` check on the pull request head. `spec.paths` does not filter pull requests (the webhook carries no file list), so this is one Actions run and one check per push to every such pull request; the example workflow passes in seconds when the pull request does not touch the spec. |
| `release` published | an SDK repo | Dispatches the spec repo's fleet workflow with the SDK repo and tag. No check. |
| cron (Worker scheduled event) | none | Dispatches the spec repo's fleet workflow once per tick for each installation with `schedule: true`. No check. |
| `workflow_run` completed, started by `workflow_dispatch` | any configured repo | If the run is one the App started, reads every run of that dispatch from GitHub and, once all finished, completes the check. |
| `installation` deleted | none | Records a tombstone. The installation is denied from then on, even if the config still lists it. |
| `ping` | none | Answers `pong`. |

Anything else from a configured repo is ignored (200). Anything from an unconfigured installation or repository is denied (403).

The combined check is `success` only when every dispatched run succeeded. A run that could not be dispatched, or that failed, makes it `failure`. A run the App could not observe (GitHub returned no run id) makes an otherwise passing set `action_required`, which blocks a required check: GitHub branch protection treats `success`, `skipped`, and `neutral` all as passing, so the App never reports `neutral` for something it did not see. A customer workflow run that itself ends `skipped` or `neutral` is reported as `neutral`, which passes; that is the workflow's own decision. An event with no targets at all also ends `neutral`. While any run is still going the check stays `in_progress`.

If GitHub refuses to create the check when the runs start (a 5xx, a timeout, a rate limit), the runs start anyway and the check is created, already completed, by whichever completion sees the last run finish. Before creating it, the App looks for a check run on the commit with the dispatch id as its external id, so a create whose response was lost is completed rather than duplicated.

## 2. How a delivery is handled

Each step is a hard stop. Nothing later runs if an earlier step refuses.

1. `POST /webhook` only. `GET /healthz` answers `{"ok":true}`. Everything else is 404 or 405.
2. Headers and size: `X-GitHub-Event` and `X-GitHub-Delivery` must be present and well formed, the body must be JSON, and it must fit the body cap (25 MiB by default, GitHub's own payload cap, so no signed delivery is refused for size; `LOCKSTEP_MAX_BODY_BYTES` lowers it). 400, 415, 413. A refused delivery logs `too_large` with its delivery id; if you lower the cap, watch for that line, because the event it carried is dropped.
3. Signature: HMAC SHA-256 of the raw bytes with the webhook secret, compared in constant time against `X-Hub-Signature-256`, before the body is parsed. 401.
4. Payload: the fields routing needs, with their types. A missing or mistyped field is a 400, never a guess.
5. Freshness: the event's own timestamp, which is inside the signed body (`repository.pushed_at`, `pull_request.updated_at`, `release.published_at`, `workflow_run.updated_at`), must be within the window (72 hours by default, the time GitHub keeps deliveries). 409 `stale_event`.
6. Routing: installation known and not uninstalled, repository named in its config, fork pull requests denied unless allowed, tag names on a safe pattern. 403 with a reason code.
7. Replay: the delivery id and the SHA-256 of the body are each claimed once, for the freshness window plus an hour. The body hash matters because GitHub does not sign the delivery id header: a captured body replayed under a new id still hits its hash. 409 `replay`.
8. Work: dispatch, or recompute the check. On Workers this runs in `waitUntil` and the response is an immediate 202, because GitHub gives a webhook 10 seconds.

## 3. Permissions, one by one

The App asks for five repository permissions and nothing at the organization level, so a repository admin can install it on selected repositories without an org owner.

| Permission | Level | Why it is needed | What it is not used for |
| --- | --- | --- | --- |
| Metadata | read | Mandatory for every App. Used to read a target repo's default branch when the config names no `ref`. | |
| Contents | read | GitHub only delivers `push` and `release` webhooks to Apps with Contents read. | The App makes no Contents API call. It never reads a file. |
| Pull requests | read | GitHub only delivers `pull_request` webhooks to Apps with Pull requests read. | No pull request API call. No comments. |
| Actions | write | `POST /repos/{o}/{r}/actions/workflows/{wf}/dispatches` starts the customer workflow. Read is included and covers `GET .../actions/runs/{id}` and the `workflow_run` webhook. | No rerun, cancel, log, artifact, cache, secret, or variable call. |
| Checks | write | Creates and completes the one `Lockstep` check run on the spec commit, and lists the check runs on that commit to find one whose create response was lost. Only Apps can create check runs. | No other repo's checks; tokens for this are scoped to the spec repo. |

Deliberately not requested:

- **Contents write.** `repository_dispatch` would need it, and it would let a stolen key push code. `workflow_dispatch` needs Actions write instead, which cannot change code. This is why the App uses `workflow_dispatch`.
- **Workflows.** The App never writes `.github/workflows`. The customer adds the workflow file once.
- **Administration, Secrets, Issues, Statuses.** Not used.

Every installation token is minted for one repository and only the permissions of the call it is for (`actions: write` to dispatch, reused to read the run that dispatch just started; `actions: read` to read a run when its completion arrives; `checks: write` on the spec repo only). A token minted to dispatch in `acme/sdk-python` cannot reach `acme/docs`, and cannot write a check. The tests run against a fake that enforces this the way GitHub does.

Webhook events: `push`, `pull_request`, `release`, `workflow_run`. `installation` is always delivered to Apps.

The manifest is `app-manifest.json`.

## 4. The workflow contract

The App sends exactly one input, `lockstep_event`, holding a JSON document. A workflow must declare it, or GitHub rejects the dispatch with 422 and the check names the repo and the reason.

```yaml
on:
  workflow_dispatch:
    inputs:
      lockstep_event:
        description: Lockstep App event (JSON, schema v1)
        required: true
        type: string
```

Schema v1 (`src/contract.ts`):

```jsonc
{
  "v": 1,
  "trigger": "spec_push",            // spec_push | spec_pull_request | sdk_release | schedule
  "dispatch_id": "push-4242-8d4e2c0f5b1a",
  "delivery_id": "72d3162e-cc78-11e3-81ab-4c9367dc0958",  // null for schedule
  "spec": { "repo": "acme/api", "sha": "8d4e...", "ref": "main", "paths": ["openapi.yaml"] },
  "pull_request": null,              // { number, head_sha, base_sha, base_ref, from_fork } on spec_pull_request
  "release": null,                   // { repo, tag, id, prerelease } on sdk_release
  "target": { "repo": "acme/sdk-python", "role": "sdk", "workflow": "lockstep.yml" }
}
```

Treat it as data. Anyone with write access to the repository can start the same workflow by hand with any input, so the workflow must check every field it uses and must pass values through `env:`, never by splicing `${{ }}` into a `run:` script. Two examples that do this:

- `examples/workflows/lockstep-sdk.yml`: in a Lockstep-generated SDK repo, regenerate from the pushed spec and fail if that changes a committed file or writes a file the SDK has not committed (a new resource's files are new files, which `git diff` alone does not see). That failure is "this SDK is stale". Files you never commit on purpose belong in `.gitignore`. `test/examples.test.ts` runs this step's shell against a scratch repository.
- `examples/workflows/lockstep-spec-pr.yml`: in the spec repo, pass at once if the pull request touches no spec path; otherwise `lockstep diff` from the spec at the merge base (checked out as a whole tree, so a split spec's `$ref` files and the file's extension survive) to the head spec, then `--observe` to fail on a break observed on the reference server. `test/examples.test.ts` runs this step too.

The examples use commands that exist on main today. Sibling pull requests add better ones, and the workflows are where they go, not the App: `lockstep verify` (drift gate, #86) in place of `generate` plus `git diff`, `lockstep pr-check` and `lockstep sync` (#81) in the spec pull request and SDK workflows, and `lockstep fleet` (#82) in the fleet workflow. The App does not change when they land, because the contract is one input and a run result.

## 5. Installation config

One JSON document for all installations, deployed as the `LOCKSTEP_INSTALLATIONS` Worker secret (it names customer repositories, so it does not belong in a committed file). The operator writes it when onboarding a customer. The App never reads routing from a customer repository, so a commit to a customer repo cannot redirect dispatches. Example: `examples/installations.example.json`.

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1` |
| `installations[].installationId` | yes | From the installation's settings URL or the `installation.created` log line |
| `installations[].account` | yes | The org or user that installed the App. Every repo below must belong to it. |
| `spec.repo` | yes | `owner/name` of the repository that holds the spec |
| `spec.branch` | no | Spec branch. Default: the repository's default branch from the webhook |
| `spec.paths` | no | Files or directories that are the spec. Empty means any push to the branch counts. A push whose commits cannot show what changed always counts: a truncated list (2048 or more commits), a force push (a rewind can roll the spec back while listing no commit), a new branch, or an empty list. |
| `workflows.pullRequest` | no | Workflow file in the spec repo for spec pull requests. Absent: pull requests are ignored. |
| `workflows.fleet` | no | Workflow file in the spec repo for SDK releases and the schedule |
| `sdks[]`, `docs[]` | no | `{ "repo", "workflow", "ref"? }`. `ref` defaults to the repo's default branch. Up to 25 in total. |
| `forkPullRequests` | no | `deny` (default) or `allow`. See the threat model before allowing. |
| `schedule` | no | `true` to run `workflows.fleet` on each cron tick |

The parser rejects unknown keys (a typo must not silently turn a rule off), repositories outside the account, overlapping repos, workflow names that are paths, and spec paths that leave the repository. The Worker refuses every request until the whole config parses.

## 6. Registering and deploying (operator steps)

Nothing below has been done. These are the steps for the operator, in order.

1. **Create the KV namespace and deploy the Worker.** Use a Workers Paid account: a delivery for more than 5 targets goes over the Free plan's 50 subrequests (section 9). Copy `wrangler.example.jsonc` to `wrangler.jsonc`, then from `apps/bot`:
   ```bash
   npx wrangler kv namespace create LOCKSTEP_KV     # put the printed id in wrangler.jsonc
   npx wrangler deploy                               # note the workers.dev URL
   ```
   Until the secrets and the KV binding exist, every request gets 500 `misconfigured`. That is the intended fail-closed state.
2. **Register the App.** Either fill in the form at Settings, Developer settings, GitHub Apps, New GitHub App (or the organization's equivalent) using the values in `app-manifest.json`, with the Webhook URL set to `https://<worker>/webhook` and a webhook secret of at least 32 random characters (`openssl rand -hex 32`). Or use the manifest flow: POST the manifest to `https://github.com/organizations/<org>/settings/apps/new` with a random `state`, then exchange the returned `code` within one hour with `POST https://api.github.com/app-manifests/<code>/conversions`. The response holds the private key (`pem`) and the `webhook_secret`; write them straight to Worker secrets and do not leave them on disk.
   Keep "Where can this GitHub App be installed?" on "Only on this account" while testing. Switch to "Any account" when onboarding the first customer. The installation config still decides who gets served.
3. **Set the secrets.**
   ```bash
   npx wrangler secret put GITHUB_APP_PRIVATE_KEY < lockstep.private-key.pem   # PKCS#1 as downloaded is fine
   npx wrangler secret put GITHUB_WEBHOOK_SECRET
   npx wrangler secret put LOCKSTEP_INSTALLATIONS < installations.json
   ```
   and the client ID as the `GITHUB_APP_CLIENT_ID` var. Delete the downloaded `.pem` after storing it.
4. **Install on a test org you own**, on selected repositories only (spec repo, one SDK repo). Copy the installation id into the config, add `examples/workflows/lockstep-sdk.yml` to the SDK repo, redeploy the config secret, push a spec change, and watch the `Lockstep` check on the spec commit.
5. **Onboard a customer.** They install the App on their spec, SDK, and docs repos (a repo admin can do it), add the workflow files, and send their installation id. Add their block to the config and update the secret.

**When a target could not be dispatched.** The check names the repository and the reason. GitHub never redelivers a webhook on its own: a redelivery is a manual action by the App owner (the App's settings, Advanced, Recent deliveries, Redeliver), and only within the freshness window. After a transient failure, or after fixing a setup error (a missing workflow file, the App not installed on that repository), either redeliver the spec push or push a new commit to the spec branch. The customer cannot redeliver an App's webhooks, so for them it is a new commit. A redelivery never starts a target twice: targets that started, or may have started, are skipped.

Optional bindings: `GITHUB_WEBHOOK_SECRET_PREVIOUS` (accepted alongside the current secret during a rotation), `GITHUB_APP_ID` (JWT issuer if no client ID is set), `GITHUB_API_URL`, `LOCKSTEP_MAX_EVENT_AGE_SECONDS`, `LOCKSTEP_MAX_BODY_BYTES`, `LOCKSTEP_CHECK_NAME`.

## 7. Local development

From the repository root (no new dependencies; it uses the root's TypeScript and Vitest):

```bash
pnpm exec tsc -p apps/bot/tsconfig.json                 # typecheck src and tests
pnpm exec vitest run --config apps/bot/vitest.config.ts  # all App tests
pnpm exec tsc -p apps/bot/tsconfig.build.json           # build to apps/bot/dist
node apps/bot/dist/dev-server.js --port 8787            # dry run: no GitHub calls, no credentials
node apps/bot/dist/sample.js push-spec                   # sign and send a fixture delivery
```

The dev server runs the same handler as the Worker behind `node:http`, with an in-memory store and a dry-run GitHub client that records calls instead of making them. `sample.js` takes any fixture name from `fixtures/` (`push-spec`, `push-unlisted-repo`, `pull-request-synchronize`, `pull-request-fork`, `release-published`, `workflow-run-completed`, `installation-created`, `installation-deleted`, `ping`), moves its signed timestamps to now, signs it with `GITHUB_WEBHOOK_SECRET` (or the built-in dev secret), and posts it with a fresh delivery id. With `LOCKSTEP_DEV_LIVE=1` and every Worker binding in the environment the dev server calls GitHub for real; that is only useful after step 6.

Fixtures keep the shape of GitHub's recorded payload examples (octokit/webhooks), with API link fields dropped and names moved to a fictional `acme` org.

## 8. Threat model

**Assets.** The App private key (it can mint tokens for every installation). The webhook secret (it lets a sender forge deliveries). Customer Actions minutes and the secrets their workflows hold. The integrity of the `Lockstep` check, which a customer may make required.

**Trust boundaries.** GitHub to the Worker (webhooks, signed). The Worker to GitHub (REST, App JWT and installation tokens). The Worker to the customer workflow (one JSON input). The operator to the Worker (the installation config).

| Threat | Mitigation | Residual |
| --- | --- | --- |
| Forged delivery | HMAC SHA-256 over the raw body, constant-time compare, checked before parsing. No secret configured means every delivery fails. | A leaked webhook secret allows forged deliveries until rotated. Rotate with the `_PREVIOUS` binding. |
| Replayed delivery (same or new delivery id) | Delivery id and body hash claimed once; signed timestamp must be inside the window, so a replay older than the window fails on age and a newer one fails on the claim. Per-target dispatch records make even a successful replay start nothing twice. | Inside one isolate the claim is checked and set before the first await, and runs of one dispatch id share a single flight, so concurrent copies cannot both pass. Across isolates or locations, Workers KV has no compare-and-set: two copies landing at the same moment in two places could both pass and each start the workflows. A Durable Object store would close it. |
| Event from a stranger's installation | Deny unless the installation id is in the operator's config. Uninstalls leave a tombstone. | None known. |
| Event from an unlisted repo in a configured installation | Deny unless the repository is named in that installation's config. | None known. |
| Rerouting by a customer repo commit | Routing lives only in the operator config, never in a repository file. | The operator config is a single point of trust. |
| Fork pull request steering a privileged workflow ("pwn request") | Fork pull requests are denied by default. The workflow is dispatched from the spec branch, never from the PR head, so a PR cannot change the workflow that runs. | With `forkPullRequests: allow`, the customer workflow must not run fork code with secrets. |
| Injection through workflow inputs (branch, path, tag names) | Values are SHAs, repo names, or pass conservative patterns; tags like `v1$(curl ...)` are denied. The examples read the input through `env:` and re-validate. | Anyone with write access to a target repo can dispatch the same workflow by hand with any input; workflows must validate, as the examples do. |
| Stolen App private key | Tokens are per repository and per permission, and the App holds no Contents write, Workflows, Administration, or Secrets permission, so a stolen key cannot push code or read secrets. GitHub allows 25 keys; rotate by adding a new key, updating the secret, then deleting the old one. | A stolen key can dispatch any `workflow_dispatch` workflow in installed repos (with attacker-chosen inputs, at the default branch's code), read and rerun or cancel Actions runs, read run logs, and write checks. Store the key only as a Worker secret. |
| Secret leakage through logs or responses | Logger accepts a closed set of fields (ids, repo names, reason codes); responses carry reason codes only. A test asserts that logs contain no secret, signature, token, key, or payload text. | Cloudflare holds the secrets at rest. |
| Denial of service (large or many deliveries) | The body is read as a stream and dropped at the cap (25 MiB, GitHub's own), with or without a Content-Length, before signature work. Cheap `workflow_run` filters run before storage reads; at most 25 targets per installation. | A flood of validly signed deliveries needs the webhook secret. Unsigned floods cost one capped read and one HMAC each, up to 25 MiB per request at the default cap; lower `LOCKSTEP_MAX_BODY_BYTES` if your pushes are small. |
| Work cut off or stuck (Workers stop background work 30 seconds after the response; GitHub stalls or rate limits) | Every GitHub call has an 8 second timeout. A 5xx on the calls that start a target is retried inline, twice at most, within the first 3 seconds. Anything that did not start (a 5xx that outlasted those retries, a 429, a rate-limited 403, a timeout before the dispatch request, a 4xx setup error) releases the delivery claim, so a redelivery retries only what did not start. A completion whose run is not indexed yet, or whose check write failed, is also released, and so is a dispatching delivery whose final check write failed. | A Worker killed in the middle of a call can still leave a delivery claimed with nothing dispatched; redelivery is then refused until the window passes. There is no durable retry queue. |
| Double start of a workflow | Per-target outcome records, single flight per dispatch id in an isolate, and no retry is offered when a started workflow's record could not be stored (a missed run can be redone by hand; a double release or sync job may not be undoable). A dispatch request that got no answer (a timeout or a dropped connection) is recorded as unknown and never sent again, inline or on a redelivery; the check ends `action_required` and names the repository. | Concurrent copies across isolates (see the replay row). The App takes a 5xx answer to a dispatch as GitHub not having started the run, and retries it; if GitHub ever started a run and still answered 5xx, that run would start twice. |
| Check spoofing | Only the App can write its check run. The check is recomputed from GitHub's run states, not from webhook bodies, and an in-progress state never overwrites a final one. A run the App could not observe ends `action_required`, never `neutral`, because a required check passes on `neutral`. | Someone with write access to a target repo can rerun a failed run until it passes; the check follows GitHub's latest attempt. |
| Customer code on Lockstep infrastructure | None runs: the App executes no customer code and stores no customer content. Storage holds delivery ids, body hashes, dispatch ids, run ids, check ids, and repo names, each with a 30-day or shorter TTL. | |

## 9. Limits and what is not done

- Not deployed and not registered. The Worker entry, `wrangler.example.jsonc`, and the manifest are untested against real Cloudflare and GitHub.
- Call budget. Workers counts every GitHub call and every KV call against a per-invocation subrequest limit: 50 on Workers Free, 10,000 on Workers Paid. For an event with N targets, the delivery that dispatches makes 4N+2 GitHub calls (per target: one token mint, one default branch read when the target names no `ref`, the dispatch, and one run read with the dispatch token; plus the check token and the check create) and at most 3N+8 KV calls. If every run has already finished it reads the runs once more and writes the check, 5N+3 at most. The completion that settles the check makes at most 3N+2 GitHub calls and N+7 KV calls. An inline retry of a 5xx adds one or two calls for that target, only on that failure. On Workers Free that caps an installation at 5 targets; past the limit, calls fail as retryable errors and the check goes red. On Workers Paid the 25-target cap needs about 210 at most. `test/app.test.ts` (subrequest budget) keeps these numbers true.
- KV is eventually consistent (see the threat model). Correctness of the combined check does not depend on it: every record is write-once and the check is recomputed from GitHub.
- A run that never finishes leaves the check `in_progress`. There is no sweep that times it out yet.
- During a re-run of a dispatched workflow the check keeps showing the previous result until the new attempt finishes; the App writes final states only, so a late in-progress write can never mask a finished result.
- Two completion events can race: one reads attempt 1, the other writes attempt 2's result, then the first writes. The settle step reads the runs twice and writes only if nothing moved in between, which narrows the window to the length of one PATCH. GitHub has no conditional update for check runs, so it cannot be closed from here.
- On a GitHub server that answers a dispatch with 204 and no run id (a server without API version 2026-03-10), the run is dispatched but untracked, and the check ends `action_required`. On such a server, do not make the `Lockstep` check required.
- No GitHub Marketplace plan handling, no per-installation billing, no customer self-serve config. Onboarding is an operator step.
- The App reports a check. It does not comment on pull requests or open fix pull requests; those belong in the customer workflows (`lockstep` commands), which keeps customer code and tokens in customer Actions.
