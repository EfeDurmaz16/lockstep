// @ts-nocheck: an entry fixture, lowered as text and never compiled.
// Synthetic. Generated-style SDK of exported functions over one shared client (hey-api shape).
import { client } from "./client.js";

export const listPets = (options) => client.get({ url: "/pets", ...options });

export function createPet(options) {
  return client.post({ url: "/pets", ...options });
}
