import { Command } from "commander";

const send = new Command("send")
  .description("Send a message")
  .requiredOption("--to <address>", "Recipient")
  .requiredOption("--subject <text>", "Subject")
  .option("--body <text>", "Plain text body")
  .option("--priority <level>", "low, normal or high");

const list = new Command("list")
  .option("--limit <n>", "Page size")
  .option("--status <status>", "Filter by status");

const get = new Command("get").argument("<id>", "Message id");

export const messages = new Command("messages")
  .description("Send and read messages")
  .addCommand(list, { isDefault: true })
  .addCommand(send)
  .addCommand(get);

const program = new Command()
  .name("parcel")
  .option("--api-key <key>", "API key")
  .option("--json", "JSON output")
  .addCommand(messages);

program.parse();
