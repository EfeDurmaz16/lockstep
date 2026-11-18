// Synthetic. A client whose constructor takes one options object, read from the types field.
export interface ClientOptions {
  apiKey?: string;
  baseURL?: string;
  timeout?: number;
  defaultHeaders?: Record<string, string>;
}
declare class Widgets {
  list(): Promise<unknown>;
  create(body: object): Promise<unknown>;
}
export declare class Acme {
  constructor(options?: ClientOptions);
  widgets: Widgets;
  get(path: string): Promise<unknown>;
  private _secret;
}
export default Acme;
