// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of tj/commander.js (MIT). No vendor text.
import { Command } from "commander";
import { makeTagCommand } from "./tag.js";

const program = new Command("tagger");
program.addCommand(makeTagCommand());
program.parse(process.argv);
