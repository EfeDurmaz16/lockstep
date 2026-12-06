// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of oclif (MIT). No vendor text.
import { BaseCommand } from "../base.js";

export default class Login extends BaseCommand {
  static description = "Store a token on this machine";

  async run(): Promise<void> {
    this.log("saved");
  }
}
