/**
 * The marks the engine's own parts write on an exchange, in one place below the targets and the
 * judge: whoever writes a mark and whoever reads it import the same name.
 */

/** The status of an answer the proxy or a target wrote in the API's place: nothing the API said. */
export const REFUSED_STATUS = 599;
/** Carries the reason of a REFUSED_STATUS answer. An answer without it came from the API. */
export const REFUSED_HEADER = "x-lockstep-refused";
/** Set by the stand-in on an answer that failed its own response schema; the value is the number of issues. */
export const STANDIN_INVALID_HEADER = "x-lockstep-standin-invalid";

/**
 * On an answer a fault plan planted (a 429, a 503): the engine's own plant, not the target's
 * answer. The response judge does not read its status or body; what the subject did about it is
 * still judged. It travels with the recorded exchange, so a replay reads it the same way.
 */
export const PLANTED_HEADER = "x-lockstep-planted";

/** The header an idempotency key travels in when the operation declares none. Senders and the attempts judge read this one name. */
export const DEFAULT_IDEMPOTENCY_HEADER = "idempotency-key";
