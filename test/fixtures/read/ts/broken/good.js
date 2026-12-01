// Synthetic. A file that parses, next to one that does not.
export function ping(client) {
  return client.get('/ping');
}
