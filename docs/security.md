# Security

Tokens live in the environment. The default name is `LOCKSTEP_TOKEN`. Override with `api.tokenEnv` in `lockstep.yaml`.

Never put a token in:

- `lockstep.yaml`
- reports
- traces
- HTML
- screenshots
- fixtures
- git

`lockstep audit` redacts known secret keys before it writes the audit folder. Harbor's fixture token must not appear in that folder.

`diff --observe --base-url` does not send `LOCKSTEP_TOKEN` unless you pass `--token`.

Live observe does not POST.

If a report, log, or commit would show a credential, stop and redact.
