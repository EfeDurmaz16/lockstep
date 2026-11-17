/** A parsed SPDX license expression.
 *
 * Grammar (SPDX 2.3 Annex D, the subset npm packages use):
 *
 *   or      := and ("OR" and)*
 *   and     := with ("AND" with)*
 *   with    := primary ("WITH" exception-id)?
 *   primary := "(" or ")" | license-id
 *
 * AND binds tighter than OR, so "A OR B AND C" is "A OR (B AND C)".
 * Operators are matched case-sensitively, as the spec asks; a lowercase "or"
 * is an id and makes the expression unparseable. */
export type SpdxExpression =
  | { kind: "license"; id: string }
  | { kind: "with"; license: SpdxExpression; exception: string }
  | { kind: "and" | "or"; left: SpdxExpression; right: SpdxExpression };

export type SpdxParse = { ok: true; expression: SpdxExpression } | { ok: false; reason: string };

type Token = "(" | ")" | "AND" | "OR" | "WITH" | { id: string };

const ID = /^[A-Za-z0-9][A-Za-z0-9.\-+:]*$/;

function tokenize(text: string): Token[] | string {
  const tokens: Token[] = [];
  for (const raw of text.split(/(\(|\)|\s+)/)) {
    if (!raw || /^\s+$/.test(raw)) continue;
    if (raw === "(" || raw === ")" || raw === "AND" || raw === "OR" || raw === "WITH") tokens.push(raw);
    else if (ID.test(raw)) tokens.push({ id: raw });
    else return `unexpected ${JSON.stringify(raw)}`;
  }
  return tokens;
}

/** Parse an SPDX expression. Anything outside the grammar is a failure with a
 * reason, never a guess. */
export function parseSpdx(text: string): SpdxParse {
  const tokens = tokenize(text);
  if (typeof tokens === "string") return { ok: false, reason: tokens };
  let at = 0;
  const peek = (): Token | undefined => tokens[at];
  const describe = (token: Token | undefined): string => (token === undefined ? "end of expression" : typeof token === "string" ? token : token.id);

  const primary = (): SpdxExpression => {
    const token = peek();
    if (token === "(") {
      at += 1;
      const inner = or();
      if (peek() !== ")") throw new Error(`expected ) but found ${describe(peek())}`);
      at += 1;
      return inner;
    }
    if (token && typeof token === "object") {
      at += 1;
      return { kind: "license", id: token.id };
    }
    throw new Error(`expected a license id or ( but found ${describe(token)}`);
  };
  const withExpression = (): SpdxExpression => {
    const license = primary();
    if (peek() !== "WITH") return license;
    at += 1;
    const exception = peek();
    if (!exception || typeof exception !== "object") throw new Error(`expected an exception id after WITH but found ${describe(exception)}`);
    at += 1;
    return { kind: "with", license, exception: exception.id };
  };
  const and = (): SpdxExpression => {
    let left = withExpression();
    while (peek() === "AND") {
      at += 1;
      left = { kind: "and", left, right: withExpression() };
    }
    return left;
  };
  const or = (): SpdxExpression => {
    let left = and();
    while (peek() === "OR") {
      at += 1;
      left = { kind: "or", left, right: and() };
    }
    return left;
  };

  try {
    const expression = or();
    if (at !== tokens.length) return { ok: false, reason: `unexpected ${describe(peek())}` };
    return { ok: true, expression };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Does the expression grant use under the allowlist? OR needs one allowed
 * side, AND needs both. A WITH exception or an "or later" + is a different
 * grant than the bare id and counts as unknown, so it is not allowed. */
export function spdxSatisfies(expression: SpdxExpression, allowed: readonly string[]): boolean {
  switch (expression.kind) {
    case "license":
      return !expression.id.endsWith("+") && allowed.includes(expression.id);
    case "with":
      return false;
    case "and":
      return spdxSatisfies(expression.left, allowed) && spdxSatisfies(expression.right, allowed);
    case "or":
      return spdxSatisfies(expression.left, allowed) || spdxSatisfies(expression.right, allowed);
  }
}
