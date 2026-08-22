# P5 taxonomy

Reviewer words only. No conclusions that a cell does not support.

## openai (loss)

- opus ship=theirs handwritten=unsure: A's named resource classes with runnable copy-paste examples and a typed error hierarchy read cleaner than B's object-literal namespace with an inline anonymous response shape and a `{ ... }` placeholder example.
  handwritten why: Both look machine-shaped: A's uniform doc blocks and B's mechanical `@param body Request body.` lines are template output, and B's subclass-per-error-type layout is tidy enough to be either.
- sol ship=both handwritten=unsure: Both offer clear resource methods, useful types, and practical errors.
  handwritten why: Both contain strong signs of generated declarations.
- grok ship=theirs handwritten=theirs: I would ship A because the methods have real examples and clear create/retrieve names.
  handwritten why: The usage examples look authored, while B uses placeholders and generic path-parameter comments.

## cloudflare (loss)

- opus ship=neither handwritten=unsure: A stacks three or four positional string path params in a row with lowercase snake type names like `access_single_response_9`, and B's excerpt is mostly stray interfaces plus a deeply generic error base, so neither surface is pleasant to call.
  handwritten why: A's numbered schema names are clearly derived from a spec, and B's three-parameter generic error class with defaults is boilerplate that could come from either a person or a template.
- sol ship=theirs handwritten=unsure: B has clearer model names and a more coherent error surface.
  handwritten why: Neither excerpt shows reliable evidence of manual authorship.
- grok ship=theirs handwritten=theirs: I would ship B because the types have real names instead of numbered schema leftovers.
  handwritten why: Nested Mechanism types look designed; A's numbered response types look dumped.

## anthropic (loss)

- opus ship=theirs handwritten=unsure: A leaks transport detail into the signature with an inline header bag typed `string | number | boolean` and a redundant passthrough wrapper, while B at least models error type and request identifiers as first-class readable fields.
  handwritten why: A's mechanical delegation of every argument to a `Fn` suffix and B's uniform error subclasses both smell generated, so I cannot separate them from this slice.
- sol ship=neither handwritten=unsure: A exposes an unwieldy header argument while B barely shows the operation surface.
  handwritten why: Both look mechanically assembled from declarations.
- grok ship=neither handwritten=theirs: I would ship neither: A exposes auth as a call header, and B has no operations.
  handwritten why: B's error fields read as designed; A's header union reads as a spec dump.

## polar (loss)

- opus ship=both handwritten=unsure: A documents every field with meaning and nullability, and B gives the thing callers actually want for a list endpoint: an async iterator for pagination with the old name kept and marked deprecated.
  handwritten why: A's per-field prose reads authored but the schema constant beside it is machine emitted, and B's deprecation note is a maintainer habit, so the signal points both ways.
- sol ship=ours handwritten=unsure: B provides direct listing and convenient async pagination despite rough internal names.
  handwritten why: Both have visible schema-driven naming and structure.
- grok ship=both handwritten=unsure: I would ship both: A for the grant model and domain error, B for list and paginate.
  handwritten why: A has schema $ artifacts and B has generated helper names, so I cannot tell.

## vercel (loss)

- opus ship=theirs handwritten=unsure: A inlines a huge anonymous return object with a seventeen-member string union and names a method after its own namespace, whereas B uses named request and response types and verb-first method names that scan instantly.
  handwritten why: A's collision-prone method name and unnamed response shape look emitted without review, and B's request-object uniformity is equally templatable, so neither reads as clearly human.
- sol ship=theirs handwritten=unsure: B uses clear operation names and request objects instead of bulky inline signatures.
  handwritten why: The polished surface could still come from structured generation.
- grok ship=theirs handwritten=unsure: I would ship B because read/update/delete are named methods, not a misnamed accessGroups update.
  handwritten why: Both look generated: B repeats remarks and A dumps a permission union.

