import { jsonEqual } from "./normalize.js";

export const REFERENCE_STREAM_EVENTS: unknown[] = [
  { type: "response.output_text.delta", delta: "Hi" },
  { type: "response.function_call_arguments.done", arguments: "{}" },
  { type: "response.audio_transcript.delta", delta: "hello" },
];

const MAX_EVENTS = 32;

export function parseSseEvents(text: string, maxEvents = MAX_EVENTS): unknown[] {
  const events: unknown[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (!buf.length) return;
    const raw = buf.join("\n");
    buf = [];
    if (!raw || raw === "[DONE]") return;
    try {
      events.push(JSON.parse(raw));
    } catch {
      events.push(raw);
    }
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("data:")) buf.push(line.slice(5).replace(/^ /, ""));
    else if (line === "") flush();
    if (events.length >= maxEvents) return events;
  }
  flush();
  return events.slice(0, maxEvents);
}

export function encodeSse(events: unknown[]): string {
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
}

export function compareEvents(http: unknown[], client: unknown[]): string | undefined {
  if (http.length !== client.length) return `sse: expected ${http.length} events, observed ${client.length}`;
  for (let i = 0; i < http.length; i += 1) {
    if (jsonEqual(http[i], client[i])) continue;
    const expected = eventType(http[i]);
    const observed = eventType(client[i]);
    if (expected && observed && expected !== observed) {
      return `sse: event ${i} type expected ${expected}, observed ${observed}`;
    }
    return `sse: event ${i} drift`;
  }
  return undefined;
}

function eventType(value: unknown): string | undefined {
  if (typeof value === "object" && value !== null && "type" in value && typeof value.type === "string") {
    return value.type;
  }
  return undefined;
}
