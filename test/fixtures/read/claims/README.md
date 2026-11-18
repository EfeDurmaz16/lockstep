# Claims fixtures

Synthetic sources and specs for `test/read-claims.test.ts`, `test/fleet-reader.test.ts`,
`test/read-command.test.ts` and the sub-client case in `test/adapt-v2-review.test.ts`. No file here is
copied from a third-party repository: `resend-go` and `openai-js` reproduce the call shapes of the
R6 cases in `understand-readers.md` (resend-go: a route built through a helper the reader does not
follow, two true absences; openai npm: list methods whose verb is only a name guess) with code
written for these tests.
