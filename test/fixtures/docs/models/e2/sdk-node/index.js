// A hand-written stand-in for a Harbor Node SDK, for the run tier tests: it calls the documented host.
export class Harbor {
  constructor(options = {}) {
    this.key = options.apiKey;
    this.baseUrl = options.baseUrl ?? "https://api.harbor.test";
    const get = async (path) => {
      const response = await fetch(`${this.baseUrl}${path}`, { headers: { authorization: `Bearer ${this.key}`, accept: "application/json" } });
      return response.json();
    };
    this.customers = { list: () => get("/v1/customers"), retrieve: (id) => get(`/v1/customers/${id}`) };
  }
}
