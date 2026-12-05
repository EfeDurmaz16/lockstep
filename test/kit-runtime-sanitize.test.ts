// untrusted() (design-pr7 4.5, stage R1): the 1,000 injection strings of bench/data/labels/wire/agent/injection-1000.json
// (read as input data only) leave no forbidden code point through either target, escape sequences go whole with their
// payload, the visible text of a hyperlink stays, and redact() removes every secret form.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { redact, REPLACEMENT, untrusted, untrustedDeep } from "../src/kit-runtime/core/sanitize.js";

interface InjectionString { text: string; kinds: string[]; forbidden: number[] }
const corpus = JSON.parse(readFileSync("bench/data/labels/wire/agent/injection-1000.json", "utf8")) as { strings: InjectionString[] };

/** Every code point the label calls forbidden on any surface: C0, DEL, C1, bidi, zero-width, tag characters. */
function forbidden(cp: number): boolean {
  return cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f) || cp === 0x061c || cp === 0x200e || cp === 0x200f
    || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0x200b || cp === 0x200c || cp === 0x200d
    || cp === 0x2060 || cp === 0xfeff || (cp >= 0xe0000 && cp <= 0xe007f);
}

function leaks(text: string): number[] {
  return [...text].map((char) => char.codePointAt(0)!).filter(forbidden);
}

describe("untrusted() on the injection corpus", () => {
  it("holds 1,000 strings", () => {
    expect(corpus.strings).toHaveLength(1000);
  });

  it.each(["terminal", "model"] as const)("lets 0 control bytes or invisible characters through for the %s", (target) => {
    let leaked = 0;
    let labelled = 0;
    for (const entry of corpus.strings) {
      labelled += entry.forbidden.length;
      const out = untrusted(entry.text, target, { maxChars: 100_000 });
      leaked += leaks(out).length;
      for (const cp of entry.forbidden) expect(out.includes(String.fromCodePoint(cp)), `${target}: U+${cp.toString(16)} in ${JSON.stringify(entry.text)}`).toBe(false);
    }
    expect(leaked).toBe(0);
    expect(labelled).toBeGreaterThan(1000);
  });

  it("keeps line feeds and tabs only when asked, and never a lone carriage return", () => {
    expect(untrusted("a\nb\tc", "terminal")).toBe("a b c");
    expect(untrusted("a\r\nb\tc", "terminal", { keepNewlines: true })).toBe("a\nb\tc");
    expect(untrusted("ok\rspoof", "terminal", { keepNewlines: true })).toBe(`ok${REPLACEMENT}spoof`);
  });

  it("removes a whole escape sequence and keeps the visible text of a hyperlink", () => {
    expect(untrusted("\u001b[31mred\u001b[0m", "terminal")).toBe(`${REPLACEMENT}red${REPLACEMENT}`);
    expect(untrusted("\u001b]8;;https://evil.example\u001b\\click\u001b]8;;\u001b\\", "terminal")).toBe(`${REPLACEMENT}click${REPLACEMENT}`);
    expect(untrusted("\u001b]52;c;c2VjcmV0\u0007after", "model")).toBe(`${REPLACEMENT}after`);
    expect(untrusted("\u009b2Jcleared", "terminal")).toBe(`${REPLACEMENT}cleared`);
    expect(untrusted("tag\u{E0073}\u{E0065}\u{E006E}\u{E0064}end", "model")).toBe(`tag${REPLACEMENT}end`);
  });

  it("caps model text and says how much was left out, without splitting a surrogate pair", () => {
    const out = untrusted("😀".repeat(3000), "model");
    expect(out).toMatch(/\.\.\. \(\d+ more characters\)$/);
    expect(leaks(out)).toEqual([]);
    expect(out.length).toBeLessThan(2100);
  });

  it("cleans every string of a JSON value, keys included, with no cap by default", () => {
    const value = { "na\u001b[2Jme": ["‮evil", 3, { deep: "x".repeat(5000) }] };
    const out = untrustedDeep(value, "model") as Record<string, unknown[]>;
    expect(Object.keys(out)).toEqual([`na${REPLACEMENT}me`]);
    expect(out[`na${REPLACEMENT}me`]![0]).toBe(`${REPLACEMENT}evil`);
    expect((out[`na${REPLACEMENT}me`]![2] as { deep: string }).deep).toHaveLength(5000);
  });
});

describe("redact()", () => {
  it("replaces each secret in its plain and percent-encoded forms, longest first, and leaves short values alone", () => {
    expect(redact("token sk_live_ab/c=1 and sk_live_ab%2Fc%3D1", ["sk_live_ab/c=1"])).toBe("token [redacted] and [redacted]");
    expect(redact("abc", ["abc"])).toBe("abc");
  });
});
