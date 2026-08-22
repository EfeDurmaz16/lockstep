import { prepareFamily2Panel } from "../../dist/src/parity-panel.js";

const { panelPath, pairs } = prepareFamily2Panel();
for (const pair of pairs) {
  console.log(`${pair.id} ours=${pair.oursFirst ? "A" : "B"}`);
}
console.log(panelPath);
