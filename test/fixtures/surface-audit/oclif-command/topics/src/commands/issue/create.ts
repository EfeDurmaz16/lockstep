// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of oclif (MIT). No vendor text.
import { Args, Command, Flags } from "@oclif/core";

export default class IssueCreate extends Command {
  static description = "Create an issue";
  static args = { title: Args.string({ required: true }) };
  static flags = { label: Flags.string({ required: false }), project: Flags.string({ required: true }) };

  async run(): Promise<void> {
    const { args } = await this.parse(IssueCreate);
    await fetch("https://api.issues.example.test/v1/issues", { method: "POST", body: JSON.stringify({ title: args.title }) });
  }
}
