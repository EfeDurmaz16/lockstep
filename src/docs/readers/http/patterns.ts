// RegExp sources the templates share: quoted strings with their escapes. A capture group holds the inside of the quotes.

/** A double-quoted string with backslash escapes. */
export const DQ = String.raw`"((?:[^"\\]|\\.)*)"`;
/** A single-quoted string with backslash escapes (PHP, Ruby, JavaScript). */
export const SQ = String.raw`'((?:[^'\\]|\\.)*)'`;
/** A single-quoted shell word, where '\'' stands for one quote. */
export const SHQ = String.raw`'((?:[^']|'\\'')*)'`;
/** The same without a capture group. */
export const SHQ_NC = String.raw`'(?:[^']|'\\'')*'`;
/** A JavaScript object key: quoted (group 1) or bare (group 2). */
export const JS_KEY = String.raw`(?:'((?:[^'\\]|\\.)*)'|([A-Za-z_$][\w$]*))`;
