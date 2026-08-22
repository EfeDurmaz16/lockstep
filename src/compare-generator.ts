import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

export const OPENAPI_GENERATOR_VERSION = "7.19.0";
export const OPENAPI_GENERATOR_JAR = `/tmp/lockstep-compare-openapi-generator-cli-${OPENAPI_GENERATOR_VERSION}.jar`;
export const OPENAPI_GENERATOR_JAR_URL =
  `https://repo1.maven.org/maven2/org/openapitools/openapi-generator-cli/${OPENAPI_GENERATOR_VERSION}/openapi-generator-cli-${OPENAPI_GENERATOR_VERSION}.jar`;

const JAVA_CANDIDATES = [
  process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/java") : "",
  "/opt/homebrew/opt/openjdk@21/bin/java",
  "/opt/homebrew/opt/openjdk@17/bin/java",
  "/opt/homebrew/opt/openjdk/bin/java",
  "java",
].filter(Boolean);

export function javaExecutable(): string {
  for (const bin of JAVA_CANDIDATES) {
    if (bin === "java" || existsSync(bin)) return bin;
  }
  return "java";
}

export function openApiGeneratorArgs(
  generator: "typescript-fetch" | "python",
  specPath: string,
  outDir: string,
): string[] {
  return ["-jar", OPENAPI_GENERATOR_JAR, "generate", "-g", generator, "-i", specPath, "-o", outDir];
}

export function recordedOpenApiGeneratorCommand(generator: "typescript-fetch" | "python"): string {
  const out = generator === "python" ? "experiments/compare/openapi-py/<id>" : "experiments/compare/openapi-ts/<id>";
  return `java -jar /tmp/lockstep-compare-openapi-generator-cli-${OPENAPI_GENERATOR_VERSION}.jar generate -g ${generator} -i <spec> -o ${out}`;
}

function runCommand(command: string, args: string[], cwd: string): Promise<{ status: number | null; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd });
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.stdout.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const finish = (status: number | null, extra = "") => {
      clearTimeout(timer);
      done({ status, stderr: `${stderr}${extra}` });
    };
    child.on("close", (status) => finish(status));
    child.on("error", (error) => finish(1, error.message));
  });
}

export async function ensureOpenApiGeneratorJar(): Promise<string | undefined> {
  if (existsSync(OPENAPI_GENERATOR_JAR)) return undefined;
  try {
    const response = await fetch(OPENAPI_GENERATOR_JAR_URL);
    if (!response.ok) return `openapi-generator jar download failed: HTTP ${response.status}`;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 1_000_000) return "openapi-generator jar download was too small";
    writeFileSync(OPENAPI_GENERATOR_JAR, bytes);
    return undefined;
  } catch (error) {
    return `openapi-generator jar download failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export async function generateWithOpenApiGenerator(opts: {
  specPath: string;
  outDir: string;
  generator: "typescript-fetch" | "python";
  cwd: string;
}): Promise<{ ok: boolean; detail: string }> {
  const missingJava = await runCommand(javaExecutable(), ["-version"], opts.cwd);
  if (missingJava.status !== 0 && /Unable to locate a Java Runtime|not found/i.test(missingJava.stderr)) {
    return { ok: false, detail: `openapi-generator needs Java: ${missingJava.stderr.trim().split("\n").at(-1) ?? "no runtime"}` };
  }
  const jarError = await ensureOpenApiGeneratorJar();
  if (jarError) return { ok: false, detail: jarError };
  mkdirSync(opts.outDir, { recursive: true });
  const result = await runCommand(javaExecutable(), openApiGeneratorArgs(opts.generator, opts.specPath, opts.outDir), opts.cwd);
  if (result.status !== 0) {
    const lines = result.stderr
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("at ") && !line.startsWith("Exception in thread"));
    const useful =
      lines.find((line) => /SpecValidationException|Error count:|Cannot find module|Unexpected token/i.test(line)) ??
      lines.find((line) => /error|exception|unsupported/i.test(line) && !/INFO/.test(line)) ??
      lines.filter((line) => !/INFO/.test(line)).at(-1) ??
      lines.at(-1);
    return { ok: false, detail: `openapi-generator failed: ${useful ?? "jar"}` };
  }
  return { ok: true, detail: recordedOpenApiGeneratorCommand(opts.generator) };
}
