# Recorded blind panel result (test fixture)

One complete round of `bench blind`, recorded once and committed, so the ingest tests read real
files instead of files they just wrote:

- `sources/kit/README.md` and `sources/gold/README.md`: two synthetic READMEs of a made-up Harbor
  SDK. Neither is a Lockstep kit or a real exemplar.
- `bundles/` and `key.json`: what `buildBundles` wrote for `cold-start/CS-10` from those two READMEs
  (coin fixed so the subject is side b). Do not edit a file under `bundles/`: the key holds the
  bundle's sha256 and ingest refuses a bundle that changed.
- `panel.json`: the answer file in the format PROMPT.md asks for. It was written by hand following
  the row's procedure. No model was called, and it says so in `panel.model`.
- `product-repo.sh`: builds the throwaway product repo whose commit id is `key.json`'s `commit`
  (fixed bytes and dates, so the id is the same every time). The test builds the same repo.

This fixture judges nothing about Lockstep. The test writes the judged record into a temp dir, never
into `bench/data/judged`. If someone ingests it with `--write` anyway, the row still reads unknown,
because the key's commit is not a commit of this repository.
