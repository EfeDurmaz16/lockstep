// @ts-nocheck
// Synthetic fixture written for Lockstep; stands in for a Speakeasy generated function. No vendor text.
export async function customersCreate(client: { baseURL: string }, request: unknown) {
  return fetch(`${client.baseURL}/v1/customers`, { method: "POST", body: JSON.stringify(request) });
}
