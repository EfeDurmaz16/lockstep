export { ToyClient, ToyClient as default } from "./client.js";
export declare class ToyError extends Error {
  readonly status: number;
  readonly headers: Headers;
}
