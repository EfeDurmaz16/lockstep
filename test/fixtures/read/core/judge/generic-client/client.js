// Synthetic. A client whose only surface is "send this URL": no per-endpoint method exists.
class Client {
  get(url, params) { return this.http.get(url, { params }); }
  post(url, body) { return this.http.post(url, body); }
}
module.exports = { Client };
