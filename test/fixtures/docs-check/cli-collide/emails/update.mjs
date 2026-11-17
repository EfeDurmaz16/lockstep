import { Command } from "commander";

export const updateCommand = new Command("update")
  .argument("[id]")
  .requiredOption("--scheduled-at <datetime>", "New time");
