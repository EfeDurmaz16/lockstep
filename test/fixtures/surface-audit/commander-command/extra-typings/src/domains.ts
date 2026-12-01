// @ts-nocheck
// Synthetic fixture written for Lockstep after the pattern of resend/resend-cli (MIT): commander through
// @commander-js/extra-typings, options declared with addOption(new Option(...)). No vendor text.
import { Command, Option } from "@commander-js/extra-typings";

export const createDomainCommand = new Command("create")
  .description("Create a domain")
  .option("--name <domain>", "Domain name")
  .addOption(new Option("--region <region>", "Sending region").choices(["us-east-1", "eu-west-1"]))
  .addOption(new Option("--tls <mode>", "TLS mode").choices(["opportunistic", "enforced"]).makeOptionMandatory())
  .action(async (opts) => {
    await fetch("https://api.domains.example.test/domains", { method: "POST", body: JSON.stringify(opts) });
  });

export const domainsCommand = new Command("domains").description("Manage domains").addCommand(createDomainCommand);
