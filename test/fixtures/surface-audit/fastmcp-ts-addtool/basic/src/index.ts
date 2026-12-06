// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of punkpeye/fastmcp (MIT). No vendor text.
import { FastMCP } from "fastmcp";
import { z } from "zod";

const server = new FastMCP({ name: "weather", version: "1.0.0" });

server.addTool({
  name: "get_forecast",
  description: "Forecast for a city",
  parameters: z.object({ city: z.string() }),
  annotations: { readOnlyHint: true, openWorldHint: true },
  execute: async (args) => {
    const res = await fetch(`https://api.weather.example.test/v1/forecast?city=${args.city}`);
    return res.text();
  },
});

server.addTool({ name: "ping", description: "Answers pong", execute: async () => "pong" });
