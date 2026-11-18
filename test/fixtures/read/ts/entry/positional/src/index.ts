// @ts-nocheck: an entry fixture, lowered as text and never compiled.
// Synthetic. No declarations shipped: the client and its constructor come from the source alone.
export class Gateway {
  constructor({ apiKey, baseUrl = "https://api.example.test" }: GatewayOptions) {
    this.http = new Http(baseUrl, apiKey);
    this.charges = new Charges(this.http);
  }
}

export class Charges {
  constructor(private http: Http) {}
  create(body: object) {
    return this.http.post("/charges", body);
  }
  list() {
    return this.http.get("/charges");
  }
}

class Http {
  constructor(private base: string, private key: string) {}
  post(path: string, body: object) {
    return fetch(this.base + path, { method: "POST", body: JSON.stringify(body) });
  }
  get(path: string) {
    return fetch(this.base + path);
  }
}
