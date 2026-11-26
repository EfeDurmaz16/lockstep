# Trimmed public SDK files for the TypeScript reader

Each folder holds a few files trimmed from one pinned public repository (named with its commit and
license in each file's header), at most 60 lines a file: the idiom a test in `test/read-eval.test.ts`
reads end to end. TypeScript files are stored with a `.txt` suffix, because the repository's own
typecheck would compile them; the test copies a folder to a temp dir and drops the suffix first.
