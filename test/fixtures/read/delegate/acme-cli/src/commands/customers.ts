// @ts-nocheck: a delegation fixture, read as text and never compiled.
// Synthetic. Commands that call the company's own SDK. "client.customers.delete()" in a comment is not a call.
import { Command } from "commander";
import { AcmeCliClient } from "../client";

export function customersCommand(program: Command, token: string) {
  const client = new AcmeCliClient({ apiKey: token });
  program.command("customers:create").action(async (options) => {
    const customer = await client.customers.create({ email: options.email });
    console.log(customer.id);
  });
  program.command("customers:list").action(async () => {
    for await (const page of client.customers.list()) console.log(page);
  });
  program.command("customers:merge").action(async (a, b) => {
    await client.customers.merge(a, b);
  });
  program.command("ping").action(() => client.ping());
}
