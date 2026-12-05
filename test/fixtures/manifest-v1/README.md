# Format 1 kit manifests

`artifact-manifest.json` and `release-manifest.json` as `lockstep generate` wrote them at
d4db4fc8 (Lockstep 0.2.0) for `examples/harbor/openapi.yaml` and `examples/widget/openapi.yaml`:

    lockstep generate examples/<name>/openapi.yaml --out <dir> --skip-go-gate

They are the input of the reader that turns a format 1 record into the format 2 shape. Do not
regenerate them: they stand for kits generated before format 2 existed.
