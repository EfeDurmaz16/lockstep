// `lockstep record ... -- <test command>`: the test command's own flags are not lockstep's.
import { describe, expect, it } from "vitest";
import { wantsHelp } from "../src/help.js";

describe("help detection", () => {
  it("runs a test command that takes --help instead of printing record's help", () => {
    expect(wantsHelp(["--target", "http://127.0.0.1:9", "--out", "a.har", "--", "node", "-e", "console.log(1)", "--help"])).toBe(false);
    expect(wantsHelp(["--", "pytest", "-h"])).toBe(false);
  });

  it("still answers lockstep's own --help and -h", () => {
    expect(wantsHelp(["--target", "x", "--help"])).toBe(true);
    expect(wantsHelp(["-h", "--", "node"])).toBe(true);
  });
});
