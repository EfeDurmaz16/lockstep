import { writeRivalFinalPacks } from "../../../dist/src/rival-panel.js";

const { selections, pairs } = writeRivalFinalPacks();
for (const row of selections) {
  console.log(
    `${row.id} comparable=${row.comparable} old=${row.mismatchedFirst} shared=${row.shared ?? "none"} ours=${row.oursFirst ? "A" : "B"}`,
  );
}
console.log(`comparable pairs: ${pairs.length}`);
