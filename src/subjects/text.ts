/**
 * The small things every subject shares, kept apart from kit.ts so a subject that needs a
 * constant does not load the kit generator with it.
 */

/** What a subject is configured with when the engine hands it no placeholder. Never a real secret. */
export const FAKE_CREDENTIAL = "lockstep-check";

/** The length a detail string of a subject may have. */
export const DETAIL_LIMIT = 4_000;

/** A detail string cut to a length a finding can carry. */
export function clip(text: string, limit: number = DETAIL_LIMIT): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)} ...` : trimmed;
}

/** The message of whatever was thrown, clipped. */
export function words(error: unknown, limit: number = DETAIL_LIMIT): string {
  return clip(error instanceof Error ? error.message : String(error), limit);
}

/** The id of the docs subject (the kit's README examples). Here, not in docs.ts, so a plan can name it without loading the fence runners. */
export const DOCS_ID = "docs";
