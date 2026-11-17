import { describe, expect, it } from "vitest";
import {
  formatToolchain,
  probePublishPrerequisites,
  probeReleaseToolchain,
  toolchainMode,
  type ToolchainProbe,
} from "../src/toolchain.js";

/** A fake machine: npm version, and which python modules import. */
function machine(options: { npm?: string; python?: boolean; build?: string; venv?: boolean; twine?: string }): ToolchainProbe {
  return (command, args) => {
    if (command === "npm") return options.npm ? { status: 0, stdout: `${options.npm}\n`, stderr: "" } : { status: 127, stdout: "", stderr: "not found" };
    if (command !== "python3" || options.python === false) return { status: 127, stdout: "", stderr: "not found" };
    if (args[0] === "--version") return { status: 0, stdout: "Python 3.9.6\n", stderr: "" };
    const script = args[1] ?? "";
    if (script.includes("'build'")) return options.build ? { status: 0, stdout: `${options.build}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "No module named build" };
    if (script.includes("'twine'")) return options.twine ? { status: 0, stdout: `${options.twine}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "No module named twine" };
    if (script === "import venv") return options.venv === false ? { status: 1, stdout: "", stderr: "No module named venv" } : { status: 0, stdout: "", stderr: "" };
    return { status: 1, stdout: "", stderr: "unexpected probe" };
  };
}

describe("toolchain probes", () => {
  it("names every gap of the pinned release toolchain in one message", () => {
    const report = probeReleaseToolchain({ nodeVersion: "v22.23.2", probe: machine({ npm: "12.2.1" }) });
    expect(report.ok).toBe(false);
    const message = formatToolchain(report, "needs:");
    expect(message).toContain("Node 26.7.0 exactly; found 22.23.2");
    expect(message).toContain("npm 11.19.0 exactly; found 12.2.1");
    expect(message).toContain("build 1.3.0; found nothing. Fix: python3 -m pip install build==1.3.0");
  });

  it("accepts the pinned release toolchain", () => {
    const report = probeReleaseToolchain({ nodeVersion: "v26.7.0", probe: machine({ npm: "11.19.0", build: "1.3.0" }) });
    expect(report.ok).toBe(true);
    expect(formatToolchain(report, "needs:")).toBe("");
  });

  it("lets a publish dry run start on Node 22 with any npm when Python can build", () => {
    const report = probePublishPrerequisites({ nodeVersion: "v22.23.2", pypi: true, probe: machine({ npm: "12.2.1", build: "1.2.2", twine: "6.1.0" }) });
    expect(report.ok, formatToolchain(report, "needs:")).toBe(true);
  });

  it("lists missing build and twine together before anything is built", () => {
    const report = probePublishPrerequisites({ nodeVersion: "v22.23.2", pypi: true, probe: machine({ npm: "12.2.1" }) });
    const missing = report.requirements.filter((row) => !row.ok).map((row) => row.tool);
    expect(missing).toEqual(["python build", "twine"]);
  });

  it("asks for twine only when PyPI is a target", () => {
    const report = probePublishPrerequisites({ nodeVersion: "v22.23.2", pypi: false, probe: machine({ npm: "12.2.1", build: "1.3.0" }) });
    expect(report.requirements.map((row) => row.tool)).not.toContain("twine");
    expect(report.ok).toBe(true);
  });

  it("refuses Node older than the documented floor", () => {
    const report = probePublishPrerequisites({ nodeVersion: "v20.19.0", pypi: false, probe: machine({ npm: "10.8.2", build: "1.3.0" }) });
    expect(report.requirements.find((row) => row.tool === "node")?.ok).toBe(false);
  });

  it("stops at a missing python3 instead of probing its modules", () => {
    const report = probePublishPrerequisites({ nodeVersion: "v22.23.2", pypi: true, probe: machine({ npm: "12.2.1", python: false }) });
    expect(report.requirements.filter((row) => !row.ok).map((row) => row.tool)).toEqual(["python3"]);
  });

  it("calls a machine pinned only when Node and npm both match", () => {
    expect(toolchainMode({ nodeVersion: "v26.7.0", probe: machine({ npm: "11.19.0" }) })).toBe("pinned");
    expect(toolchainMode({ nodeVersion: "v26.7.0", probe: machine({ npm: "12.2.1" }) })).toBe("local");
    expect(toolchainMode({ nodeVersion: "v22.23.2", probe: machine({ npm: "11.19.0" }) })).toBe("local");
  });
});
