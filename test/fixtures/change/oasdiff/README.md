# Recorded oasdiff outputs

Copied unchanged from `bench/data/labels/wire/change-impact/` at d4db4fc8 so product tests
do not import bench.

- `specs/acme-v1.yaml` is the base of every single. `specs/T<nn>.yaml` is the base with one
  planted change. `specs/acme-v2.yaml` is the combined real pair.
- `recorded/<id>.oasdiff.json` is `oasdiff changelog <base> <head> -f json` for that pair,
  produced by oasdiff v1.38.0 (the version the bench label file `singles.json` names in its
  `source` field). `recorded/<id>.diff.json` is the old `lockstep diff --json` on the same pair.
- 41 pairs, 82 files: T01 to T38 and T40 (T14 split in T14a and T14b, no T39), plus `acme`.

The labels (which change is a break) stay in bench. Do not edit these files: re-record them
from the pinned binary when the pin moves.
