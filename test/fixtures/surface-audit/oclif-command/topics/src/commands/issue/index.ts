// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of oclif (MIT). No vendor text.
import { Command } from "@oclif/core";

export default class Issue extends Command {
  static description = "List issues";

  async run(): Promise<void> {
    await fetch("https://api.issues.example.test/v1/issues");
  }
}
