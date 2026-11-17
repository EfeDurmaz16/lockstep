// import, recover and record: one module, the three table rows load it.
import { invocationCwd, resolveInvocationOut, resolveUserPath } from "../project.js";
import { arg, argsAll, positionals, positiveNumberFlag, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";

export async function run({ command, argv }: CommandContext): Promise<void> {
  // record runs the customer's test command after "--"; its flags are not ours to check.
  const split = argv.indexOf("--");
  const own = split === -1 ? argv : argv.slice(0, split);
  const { runImport, runRecover, runRecord } = await import("../recover/command.js");
  const userPath = (file: string) => resolveUserPath(file, process.cwd(), invocationCwd());
  const outPath = (file: string) => resolveInvocationOut(file, process.cwd(), invocationCwd());
  const redact = { keys: argsAll("--redact", own) };
  const rest = positionals(own);
  const result =
    command === "import"
      ? await (rest[1] || rest[0] === "har" || rest[0] === "postman"
        ? runImport({ format: rest[0] ?? "", file: userPath(rest[1] ?? ""), out: arg("--out", own) ? outPath(arg("--out", own)!) : undefined, title: arg("--title", own), baseUrl: arg("--base-url", own), force: own.includes("--force"), redact })
        : Promise.resolve(usage(command)))
      : command === "recover"
        ? await runRecover({
          sdks: argsAll("--sdk", own),
          har: argsAll("--har", own).map(userPath),
          postman: argsAll("--postman", own).map(userPath),
          docs: argsAll("--docs", own).map((docs) => (/^https?:\/\//.test(docs) ? docs : userPath(docs))),
          out: outPath(arg("--out", own) ?? "lockstep-recover"),
          title: arg("--title", own),
          baseUrl: arg("--base-url", own),
          json: own.includes("--json"),
          force: own.includes("--force"),
          redact,
        })
        : await runRecord({
          target: arg("--target", own) ?? rest[0] ?? usage(command),
          out: outPath(arg("--out", own) ?? "traffic.har"),
          port: positiveNumberFlag("--port", arg("--port", own), true),
          env: arg("--env", own),
          maxBody: positiveNumberFlag("--max-body", arg("--max-body", own), true),
          command: split === -1 ? [] : argv.slice(split + 1),
          redact,
        });
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  process.exitCode = result.exitCode;
}
