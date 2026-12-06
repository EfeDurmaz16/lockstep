// @ts-nocheck
// Synthetic fixture written for Lockstep after the pattern of resend/resend-cli (MIT). No vendor text.
import { Command } from "@commander-js/extra-typings";
import { domainsCommand } from "./domains";

const program = new Command().name("domains-cli").addCommand(domainsCommand);
program.parse();
