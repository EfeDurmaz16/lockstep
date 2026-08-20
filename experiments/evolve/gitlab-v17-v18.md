# GitLab API v17.0.0 → v18.0.0

Predicted `lockstep diff` on published OAS2 files from [gitlabhq/gitlabhq](https://github.com/gitlabhq/gitlabhq). Not a customer.

Specs fetched 2026-08-20:

- `v17.0.0/doc/api/openapi/openapi_v2.yaml` 992 operations
- `v18.0.0/doc/api/openapi/openapi_v2.yaml` 1064 operations

Both `info.version` stay `v4`. The pair still differs. This is op churn, not a Polar-style no-op.

| Kind | Count |
| --- | ---: |
| breaking | 100 |
| warning | 10 |
| safe | 367 |

Breaking is 99 `removed-operation` and 1 `field-removed` (`schema.API_Entities_Event.note.attachment` on `getApiV4ProjectsIdEvents`). Safe includes 171 `added-operation`.

## Live observe (2026-08-20)

```
lockstep diff experiments/corpus/snapshots/gitlab-v17-openapi-v2.yaml \
  experiments/corpus/snapshots/gitlab-v18-openapi-v2.yaml \
  --observe --base-url https://gitlab.com \
  --scenarios experiments/evolve/gitlab-events.yaml
```

The events GET needs `{id}`. The scenario fills `id=278964` (gitlab-org/gitlab). No token.

| Score | Count |
| --- | ---: |
| predicted breaking | 100 |
| observed gone | 1 |
| spec-ahead | 0 |

`note.attachment` is absent on live event notes. That is a true positive for a predicted response field removal on a foreign host.

Removed operations were not executed. Live observe still does not POST or DELETE.

## Command

```
lockstep diff experiments/corpus/snapshots/gitlab-v17-openapi-v2.yaml experiments/corpus/snapshots/gitlab-v18-openapi-v2.yaml
```
