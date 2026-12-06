# A kit with custom code

`openapi.yaml` is a small API (three operations on notes). The kit is not committed: a test
generates it from the spec at run time, then applies `edits.json`:

- `add`: a file the user wrote (`sdk/helpers/recent-notes.ts`). Generation never produced it.
- `edit`: one method body changed in a generated file. `find` must occur exactly once in the
  generated text; it is replaced by `replace`.
- `delete`: a generated file the user removed.

The three are what the custom-code stage (design-pr8 2.9 and 3.10) must keep across a
regeneration, and what `verify` must name until `generate` has sealed them.
test/kit-tree.test.ts fails when a generated kit no longer holds the `find` text or the deleted
file, so the fixture cannot rot in silence.
