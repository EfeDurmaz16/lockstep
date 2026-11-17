import * as API from './resources/index';

export interface ClientOptions {
  apiKey?: string;
  baseURL?: string;
}

// Not instantiated by anything and sends nothing: the old picker took a class like this.
export class Usage {
  constructor(protected readonly client: Acme) {}
}

export class Acme {
  baseURL: string;
  apiKey: string;
  constructor(clientOptions: ClientOptions = {}) {
    const { baseURL = 'https://api.acme.test/v1', apiKey = '', ...opts } = clientOptions;
    this.baseURL = baseURL;
    this.apiKey = apiKey;
    void opts;
  }

  completions: API.Completions = new API.Completions(this);
  chat: API.Chat = new API.Chat(this);
  models: API.Models = new API.Models(this);

  get(path: string, options?: any): Promise<unknown> {
    return this.request('GET', path, options);
  }
  post(path: string, options?: any): Promise<unknown> {
    return this.request('POST', path, options);
  }
  private async request(method: string, path: string, options: any = {}): Promise<unknown> {
    const response = await fetch(this.baseURL + path, {
      method,
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    return response.json();
  }
}
