import { prepareFamily3Panel } from "../../dist/src/parity-panel.js";

const { panelPath, pairs } = prepareFamily3Panel();
for (const pair of pairs) {
  console.log(`${pair.id} ours=${pair.oursFirst ? "A" : "B"}`);
}
console.log(panelPath);
