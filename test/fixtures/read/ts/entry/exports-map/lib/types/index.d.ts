// Synthetic. Reached only through the exports map; the constructor takes positional arguments.
export declare class Positional {
  constructor(token: string, baseUrl?: string);
  constructor(token: string);
  users: {
    list(): Promise<unknown>;
    get(id: string): Promise<unknown>;
  };
}
