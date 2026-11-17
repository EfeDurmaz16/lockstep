// The client is assembled at run time from a table: no class, no route the reader can see.
const table = { users: { retrieve: ["GET", (id) => `/users/${id}`], list: ["GET", () => "/users"] } };
function makeClient(options) {
  const client = {};
  for (const [resource, methods] of Object.entries(table)) {
    client[resource] = {};
    for (const [name, [verb, build]] of Object.entries(methods)) {
      client[resource][name] = (...args) => fetch(options.baseUrl + build(...args), { method: verb }).then((r) => r.json());
    }
  }
  return client;
}
module.exports = { Client: function Client(options) { return makeClient(options); } };
