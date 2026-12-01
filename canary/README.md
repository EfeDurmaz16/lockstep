# Canary

One spec change taken through the whole release loop, the way a customer's CI runs it:

1. `generate` the Harbor v1 kit into `./generated` of a scratch API repository; `verify` is green.
2. Copy that kit into an SDK repository, make one hand edit (`fixtures/hand-edit.json`), and seal it with
   `generate`; `verify` says `custom`.
3. Put the Harbor v2 spec on a pull request branch. `pr-check` runs three times: the breaking change fails, the
   second run edits the same comment, and a `lockstep:breaking-ok` label added after the event passes.
4. `bump --write` writes `.lockstep/release.json`; a rerun says `Already bumped` and writes nothing; `generate`
   and `verify` are green.
5. `sync` (train file `fixtures/train.yml`, one `generated-with-custom` target) opens one rolling pull request on
   `lockstep/kit`. The canary reads that branch back through the git data API and runs `verify` on it: exit 0,
   the hand edit kept, the version equal to what `bump` wrote. A second `sync` sends no write.

```sh
pnpm build && pnpm build:bench
node canary/run.mjs            # --fake is the default
node canary/run.mjs --report canary.json --keep
```

Exit 0 when every step passes, 1 when a step fails (each step prints `PASS` or `FAIL` with its evidence), 2 when
the canary cannot start. Pass `--engine native` to skip the oasdiff download on a machine with no network.

## Fake and live

`--fake` (the default) sends every GitHub call to bench's GitHub REST fake on a loopback socket
(`bench/criteria/ci-github/github-fake.ts`, built by `pnpm build:bench`). It is not the product's test fake, so the
build is not judged by its own double. Nothing leaves the machine except the one-time oasdiff download, which
`--engine native` avoids.

`--live` runs the same steps against api.github.com. It is the founder's run (gate G8-20 and bench row CG-11) and
agents do not run it. It needs:

- a private scratch organization with two repositories: the API repository with an open pull request (`--pr`),
  and the SDK repository holding a kit Lockstep generated (push the canary's sealed SDK folder there once;
  `--keep` leaves it under the scratch folder as `sdk/`);
- `GITHUB_TOKEN` with contents, pull requests, issues and checks write on those two repositories only.

Live mode writes a comment, a check run and the `lockstep:breaking-ok` label on the pull request, and the
`lockstep/kit` branch and its pull request on the SDK repository. It has never run: expect to adjust it on the
first founder run.

## The workflow

`.github/workflows/canary.yml` runs the script on `workflow_dispatch` only. There is no schedule: the founder
adds one when the live lane should run nightly ("canary green 3 nights in a row", G8-20). The live job reads the
token from the `LOCKSTEP_CANARY_TOKEN` secret and passes the inputs through the environment, never into the shell
text.

## Fixtures

| File | What it is |
| --- | --- |
| `fixtures/lockstep.yaml` | the API repository's project file: spec `./openapi.yaml`, kit in `./generated` |
| `fixtures/train.yml` | the train: one `generated-with-custom` SDK target on `acme/harbor-sdk` (replaced by `--sdk-repo` live) |
| `fixtures/hand-edit.json` | the hand edit made in the SDK repository and the line the pull request must keep |

The specs are `examples/harbor/openapi.yaml` (v1) and `examples/harbor/openapi-v2.yaml` (v2), read in place.
