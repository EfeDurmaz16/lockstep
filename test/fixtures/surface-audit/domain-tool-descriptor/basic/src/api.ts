// @ts-nocheck
// Synthetic fixture written for Lockstep; a small request helper. No vendor text.
const API_HOST = "https://api.hosting.example.test";

export async function apiGet(path: string) {
  return (await fetch(API_HOST + path)).json();
}
