// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of tj/commander.js (MIT). No vendor text.
import { Command } from "commander";

export function makeTagCommand() {
  const tag = new Command("tag").description("Work with tags");
  tag
    .command("delete <id>")
    .description("Delete a tag")
    .action(async (id) => {
      await fetch(`https://api.tags.example.test/v1/tags/${id}`, { method: "DELETE" });
    });
  return tag;
}
