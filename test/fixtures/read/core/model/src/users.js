// Synthetic. One literal request, one verb guessed from a name, one path the reader cannot follow.
class Users {
  list() { return this.client.get("/v1/users"); }
  history() { return this.client.getAPIList("/v1/users/history"); }
  raw(path) { return this.client.get(path()); }
}
module.exports = { Users };
