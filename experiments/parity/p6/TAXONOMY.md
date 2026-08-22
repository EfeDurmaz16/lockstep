# P6 taxonomy

Reviewer words only. No conclusions that a cell does not support.

## stripe (loss)

- opus ship=ours handwritten=theirs: Sample A documents every field well but exposes one flat error type with optional fields, while Sample B gives typed error subclasses that callers can catch directly, which matters more day to day.
  handwritten why: Sample A's error class carries hand-curated, domain-specific fields and prose advice that no schema would produce mechanically.
- sol ship=theirs handwritten=theirs: Sample A has clearer types, naming, and documentation.
  handwritten why: Sample A shows more deliberate domain modeling and error detail.
- grok ship=theirs handwritten=theirs: A has named types, a params object, and useful docs; B’s AcceptAcceptBody and Promise<quote> are awkward even though its error subclasses are cleaner.
  handwritten why: A’s AccountLink comments read authored; B’s AcceptAcceptBody and lowercase quote return type look machine-named.

## twilio (loss)

- opus ship=theirs handwritten=theirs: Sample A reads as a coherent typed surface with named option interfaces, while Sample B inlines a large response object and uses awkward machine-derived names like a method called accounts on an accounts group.
  handwritten why: Sample A uses consistent hand-chosen naming and human-worded comments, whereas Sample B leaks path-derived identifiers and an inline anonymous page shape.
- sol ship=theirs handwritten=theirs: Sample A is easier to scan and avoids awkward method names.
  handwritten why: Sample A uses simpler names while Sample B exposes mechanical schema-derived identifiers.
- grok ship=theirs handwritten=theirs: A’s status unions and create/update/list option types are usable; B’s versioned type names and accounts.accounts create path are not.
  handwritten why: A’s friendlyName default text and status unions look authored; B’s Api20100401 prefixes look generated.

