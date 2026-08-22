# P4 taxonomy

Reviewer words only. No conclusions that a cell does not support.

## openai (loss)

- opus ship=theirs handwritten=unsure: A reads cleaner with per-method examples and a coherent error hierarchy, while B leaks an inline anonymous return type and builds fields through a loose object assignment.
  handwritten why: Both show mechanical traits: A has templated example blocks, B has placeholder examples and machine-shaped names, so neither reads as authored by hand.
- sol ship=theirs handwritten=unsure: A has clearer naming, examples, and error contracts.
  handwritten why: Both samples show strong generation patterns.
- grok ship=theirs handwritten=theirs: A has real examples, camelCase params, and a clearer error model.
  handwritten why: Worked examples and retrieve(keyID) read authored; B looks template-stamped.

## cloudflare (loss)

- opus ship=theirs handwritten=unsure: A chains three bare string path parameters in an inconsistent order and returns types with numeric suffix names, which is easy to misuse; B names its types clearly.
  handwritten why: B has tidy grouped interfaces but they are the kind a schema pass would emit, and A is plainly templated, so I cannot separate them confidently.
- sol ship=neither handwritten=theirs: A leaks poor schema names while B hides the useful operations.
  handwritten why: B shows more deliberate model and error naming.
- grok ship=neither handwritten=theirs: A is hard to call safely; B shows almost no methods.
  handwritten why: Nested Mechanism types look designed; A's numbered aliases do not.

## anthropic (loss)

- opus ship=theirs handwritten=unsure: A exposes a single oddly named method with a header bag typed inline, and B shows almost no call surface, so B wins only on cleaner error typing.
  handwritten why: A's method name looks derived from a flag value rather than chosen, and B is a compiled declaration file, so neither shows an author's hand.
- sol ship=neither handwritten=theirs: A has an opaque method and unwieldy headers while B exposes no operation.
  handwritten why: B has more intentional error fields and comments.
- grok ship=neither handwritten=theirs: A's method name is unusable; B has no operations.
  handwritten why: Typed error fields look authored; encoding beta in the method name does not.

## polar (win)

- opus ship=ours handwritten=ours: B gives a real async iterator for paging plus a documented deprecation path, which matters more day to day than A's well documented field types.
  handwritten why: The deprecation note promising to keep the old name for one version reads like a maintainer's decision rather than emitted text.
- sol ship=ours handwritten=theirs: B offers a clear paginated workflow despite rough internal names.
  handwritten why: A has more careful domain types and error detail.
- grok ship=ours handwritten=unsure: B gives list and paginate; A is mostly types.
  handwritten why: A has schema-dump and None-style notes; B has stamped helper names.

## vercel (loss)

- opus ship=theirs handwritten=unsure: A inlines a long literal union and names an update method the same as its own group, while B has clear verbs and named request and response types.
  handwritten why: B's naming is consistent enough to look intentional, but its uniform doc blocks and request wrapper types are equally typical of emitted code.
- sol ship=theirs handwritten=theirs: B uses clear operation names and compact request and response types.
  handwritten why: B reads like a deliberately designed client surface.
- grok ship=theirs handwritten=unsure: B has named methods; A's update is misnamed.
  handwritten why: Both look templated; B is consistent, A has a method-name collision.

