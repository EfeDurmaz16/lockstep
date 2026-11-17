// Transport wrapper: every method forwards its url parameter. None of these is a call site.
export class Client {
  constructor(private inner: any) {}

  get(url: string, config?: object) {
    return this.inner.get(url, config);
  }

  post(url: string, body?: object) {
    return this.inner.post(url, body);
  }

  postForm(url: string, body?: object) {
    return this.inner.post(url, body, { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  }

  put(url: string, body?: object) {
    return this.inner.put(url, body);
  }

  delete(url: string) {
    return this.inner.delete(url);
  }
}
