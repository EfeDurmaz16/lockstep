// @ts-nocheck: a frontend fixture, lowered as text and never compiled.
// Synthetic. Module-level helpers: another module's helper, a variadic path join, a recursive
// helper, a loop that appends segments, and paths chosen by if/else.
export async function createEmbedding(client, params) {
  return client.request("POST", "/embeddings", params);
}

export const joinPath = (...parts: string[]) => "/" + parts.join("/");

export function nested(depth: number): string {
  if (depth > 0) return nested(depth - 1);
  return "/root";
}

export function segments(ids: string[]) {
  let path = "/items";
  for (const id of ids) path += "/" + id;
  return path;
}

export function pick(kind: string) {
  let path;
  if (kind === "a") {
    path = "/a";
  } else if (kind === "b") {
    path = "/b";
  } else {
    path = "/c";
  }
  return path;
}

export function maybe(id?: string) {
  let path = "/contacts";
  if (id) path = `/segments/${id}/contacts`;
  return path;
}

export function byVerb(verb: string) {
  let url = "/x";
  switch (verb) {
    case "GET":
    case "HEAD":
      url = "/read";
      break;
    case "POST":
      url = "/write";
      break;
  }
  const parts = [];
  parts.push("/v1", url);
  return parts;
}

export function withMethod(options) {
  if (options.body) options.method = "POST";
  return options;
}

function internalOnly() {
  return "/internal";
}
