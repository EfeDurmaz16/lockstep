// @ts-nocheck: a frontend fixture, lowered as text and never compiled.
// Synthetic. Verbs as a TS enum (postmark.js style) and as a frozen object.
export enum HttpMethod {
  GET = "GET",
  POST = "POST",
  DELETE = "DELETE",
}

export enum Retry {
  Never,
  Once,
  Twice = 5,
  More,
}

export const Verbs = Object.freeze({ Get: "GET", Put: "PUT" });
