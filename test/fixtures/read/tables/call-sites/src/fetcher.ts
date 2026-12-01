// @ts-nocheck: a table-reader fixture, read as text and never compiled.
// Synthetic, after the shape of a Fern TypeScript core fetcher (brevo-node src/core/fetcher/Fetcher.ts): log
// metadata built from the request's own variables. Its verb is a variable, so no record here is a table row.
export async function fetcherImpl(args, url, logger, method) {
  const started = { method: args.method, url: redactUrl(url), hasBody: args.body != null };
  logger.debug("Making HTTP request", started);
  const succeeded = { method: args.method, url: redactUrl(url), statusCode: 200 };
  const failed = { method: args.method, url: redactUrl(url), statusCode: 500 };
  const timedOut = { method: args.method, url: redactUrl(url), timeoutMs: args.timeoutMs };
  const aborted = { method: args.method, url: redactUrl(url), reason: "abort" };
  const retried = { method: method, url: url, attempt: 1 };
  logger.debug("HTTP request done", { succeeded, failed, timedOut, aborted, retried });
  return fetch(url, { method: args.method });
}
