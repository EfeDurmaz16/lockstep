// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of tj/commander.js (MIT). No vendor text.
import { Command } from "commander";

const program = new Command();
program.name("notes").description("Notes from the shell").version("1.0.0");

const note = program.command("note").description("Work with notes");

note
  .command("create <title>")
  .description("Create a note")
  .option("-f, --folder <id>", "folder id")
  .requiredOption("--owner <id>", "owner id")
  .action(async (title, opts) => {
    await fetch("https://api.notes.example.test/v1/notes", { method: "POST", body: JSON.stringify({ title, folder: opts.folder }) });
  });

note.command("list").description("List notes").action(listNotes);

program.command("whoami").description("Print the configured user").action(() => console.log("me"));

async function listNotes() {
  await fetch("https://api.notes.example.test/v1/notes");
}

program.parse();
