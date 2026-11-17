import { Command } from "commander";
import { updateCommand as updateDomain } from "./domains/update.mjs";
import { updateCommand } from "./emails/update.mjs";

const domains = new Command("domains").addCommand(updateDomain);
const emails = new Command("emails").addCommand(updateCommand);

new Command().name("mail").addCommand(domains).addCommand(emails).parse();
