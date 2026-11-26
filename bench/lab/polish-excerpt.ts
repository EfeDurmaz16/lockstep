import { excerptErrorTypes, excerptGeneratedResource, firstResourceName } from "./kit-panel.js";
import type { ApiIR } from "../../src/ir.js";

const CONSTRUCTOR_LINES = 12;
const RESOURCE_LINES = 40;
const ERROR_LINES = 15;

function takeLines(text: string, n: number): string {
  return text.split("\n").slice(0, n).join("\n").trim();
}

export function excerptConstructor(sdk: string): string {
  const match = /constructor\(options\??:\s*(?:ClientOptions|\{)[\s\S]*?^  \}/m.exec(sdk);
  if (match) {
    const start = sdk.lastIndexOf("export class ", match.index);
    const header = start >= 0 ? sdk.slice(start, sdk.indexOf("\n", start) + 1) : "";
    return takeLines(`${header}${match[0]}`, CONSTRUCTOR_LINES);
  }
  const options = /export type RequestOptions = \{[\s\S]*?\};/.exec(sdk);
  return options ? takeLines(options[0], CONSTRUCTOR_LINES) : "";
}

export function polishExcerpt(sdk: string, resource: string): string {
  const parts = [
    excerptConstructor(sdk),
    takeLines(excerptGeneratedResource(sdk, resource), RESOURCE_LINES),
    takeLines(excerptErrorTypes(sdk), ERROR_LINES),
  ].filter(Boolean);
  return `${parts.join("\n\n")}\n`;
}

export function polishExcerptFromIr(sdk: string, api: ApiIR): string {
  return polishExcerpt(sdk, firstResourceName(api));
}
