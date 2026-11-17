import { Command, Option } from "commander";

export const updateCommand = new Command("update")
  .argument("<id>")
  .addOption(new Option("--tls <mode>", "TLS mode").choices(["opportunistic", "enforced"]));
