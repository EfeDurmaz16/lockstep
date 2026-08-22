import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2] ? join(here, process.argv[2]) : here;
const truth = JSON.parse(readFileSync(join(dir, "truth.json"), "utf8"));

function norm(name) {
  return String(name)
    .trim()
    .replace(/^client\./, "")
    .replace(/^Vendor\./, "")
    .toLowerCase();
}

function gradeTask(guesses, needed) {
  if (!needed.length) return { ok: false, wrong: 0, guesses };
  const remaining = new Set(needed.map(norm));
  let wrong = 0;
  for (const raw of guesses) {
    const name = norm(raw);
    if (remaining.has(name)) {
      remaining.delete(name);
      if (remaining.size === 0) return { ok: true, wrong, guesses };
      continue;
    }
    if (remaining.size > 0) wrong += 1;
  }
  return { ok: remaining.size === 0, wrong, guesses };
}

function sideOf(client) {
  return truth.assignment.ours === client ? "ours" : "theirs";
}

const cells = [];
for (const file of readdirSync(join(dir, "replies")).sort()) {
  if (!file.endsWith(".json")) continue;
  const reply = JSON.parse(readFileSync(join(dir, "replies", file), "utf8"));
  const client = reply.client ?? (file.includes("-a") ? "A" : "B");
  const side = reply.side ?? sideOf(client);
  const sideKey = side === "ours" ? "ours" : "theirs";
  const rows = truth.tasks.map((task) => {
    const replied = reply.tasks?.find((row) => row.kind === task.kind);
    const guesses = replied?.guesses?.length ? replied.guesses : replied?.chosen ? [replied.chosen] : [];
    const graded = gradeTask(guesses, task[sideKey]);
    return {
      kind: task.kind,
      ask: task.ask,
      truth: task[sideKey],
      guesses: replied?.guesses ?? [],
      chosen: replied?.chosen,
      selfCompletes: replied?.completes,
      ok: graded.ok,
      wrongGuesses: graded.wrong,
    };
  });
  cells.push({
    reviewer: reply.reviewer ?? file.replace(/-.*$/, ""),
    client,
    side,
    completed: rows.filter((row) => row.ok).length,
    attempted: rows.length,
    wrongGuesses: rows.reduce((sum, row) => sum + row.wrongGuesses, 0),
    rows,
  });
}

const ours = cells.filter((cell) => cell.side === "ours");
const theirs = cells.filter((cell) => cell.side === "theirs");
const sum = (rows, key) => rows.reduce((acc, row) => acc + row[key], 0);

const results = {
  date: "2026-08-22",
  spec: truth.spec,
  generator: truth.generator,
  assignment: truth.assignment,
  grade: "naming only; mapped method must appear in guesses, or chosen when guesses is empty; vendor HTTP not used; cursor key stays list",
  cells,
  totals: {
    ours: { completed: sum(ours, "completed"), attempted: sum(ours, "attempted"), wrongGuesses: sum(ours, "wrongGuesses") },
    theirs: { completed: sum(theirs, "completed"), attempted: sum(theirs, "attempted"), wrongGuesses: sum(theirs, "wrongGuesses") },
  },
};

writeFileSync(join(dir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify({ spec: truth.spec, totals: results.totals }, null, 2));
for (const cell of cells) {
  console.log(`${cell.reviewer} ${cell.client} ${cell.side} ${cell.completed}/${cell.attempted} wrong=${cell.wrongGuesses}`);
}
