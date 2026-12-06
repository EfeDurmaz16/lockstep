// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of punkpeye/fastmcp (MIT). No vendor text.
import type { FastMCP } from "fastmcp";

async function deleteAlert(args: { id: string }) {
  await fetch(`https://api.weather.example.test/v1/alerts/${args.id}`, { method: "DELETE" });
  return "ok";
}

export function addAlertTools(server: FastMCP) {
  server.addTool({ name: "delete_alert", description: "Delete an alert", annotations: { destructiveHint: true }, execute: deleteAlert });
  server.addTool({ name: "list_alerts", description: "List alerts", execute: async () => (await fetch("https://api.weather.example.test/v1/alerts")).text() });
}
