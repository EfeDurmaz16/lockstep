// @ts-nocheck
// Synthetic fixture written for Lockstep; stands in for a Speakeasy generated function. No vendor text.
export async function customersGet(client: { baseURL: string }, id: string) {
  return fetch(`${client.baseURL}/v1/customers/${id}`);
}
