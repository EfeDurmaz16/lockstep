interface Logger {
  error(...args: unknown[]): void;
  warn(...args: unknown[]): void;
}
export declare class Completions {
  create(body: unknown): Promise<unknown>;
  retrieve(id: string): Promise<unknown>;
}
export declare class Chat {
  completions: Completions;
}
export declare class ToyClient {
  chat: Chat;
  logger: Logger;
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
}
