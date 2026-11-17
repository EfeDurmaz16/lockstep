// Written for lockstep adapt tests: the declarations name a client, the JavaScript builds it
// from a factory the source reader cannot follow, so the only surface is the declared names.
export declare class Users {
  retrieve(id: string): Promise<unknown>;
  list(): Promise<unknown>;
}
export declare class Client {
  constructor(options: { baseUrl?: string; token?: string });
  users: Users;
}
