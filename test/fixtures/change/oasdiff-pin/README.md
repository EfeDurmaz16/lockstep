# Changelogs recorded by the pinned oasdiff

Every file here is the output of the oasdiff release that `src/change/wire/pin.ts` pins
(v1.38.0, `oasdiff_1.38.0_darwin_all.tar.gz`, sha256 `8a85428d...604c18`), run as
`oasdiff changelog <base> <head> -f json --flatten-allof`, the exact command `runOasdiff` runs.
Unlike `../oasdiff/recorded/`, the rows keep every field oasdiff writes (`fingerprint`,
`comment`, `baseSource`, `revisionSource`).

- `singles/<id>.oasdiff.json`: `../oasdiff/specs/acme-v1.yaml` to `../oasdiff/specs/<id>.yaml`,
  the 40 planted single changes (T01 to T38 and T40, T14 split in T14a and T14b, no T39).
  They equal the old recordings on id, text, operation and path.
- `acme.oasdiff.json`: `acme-v1.yaml` to `acme-v2.yaml`, the combined pair (61 rows).
- `intercom/`: Intercom's public OpenAPI 2.14
  (`intercom/Intercom-OpenAPI@cbdddf6f`, `descriptions/2.14/api.intercom.io.yaml`, sha256
  `9d52eb6e...9024b`) and 2.16 (`@f569ff64`, `descriptions/2.16/api.intercom.io.yaml`, sha256
  `b0f818d5...926f0`), gzipped, with the changelog between them (1,106 rows; 1,109 without
  `--flatten-allof`).

- `pairs/<id>.base.yaml`, `pairs/<id>.head.yaml`, `pairs/<id>.oasdiff.json`: small pairs a test
  names, recorded from inside `pairs/`. `unmodeled`: operations whose only success response is a
  `2XX` range (the legacy model left them out); GET /jobs is removed, POST /jobs changes.

`test/helpers/oasdiff-stub.mjs` replays these files for the exact base and head bytes it is
given. When the pin moves, record them again with the new binary (same command, run from
`../oasdiff/specs` so `baseSource.file` names the spec file) and regenerate the table with
`scripts/oasdiff-model.mjs`.
