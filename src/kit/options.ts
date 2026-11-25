/** Classic mode emits one tool definition per modeled operation, so operation count is tool count. */
export const MCP_CLASSIC_MAX = 15;

export type McpMode = "code" | "classic";

export interface GenerateStyle {
  fullDocs?: boolean;
  conventionalOrder?: boolean;
  blankLineRhythm?: boolean;
}

export const DEFAULT_GENERATE_STYLE: Required<GenerateStyle> = {
  fullDocs: true,
  conventionalOrder: false,
  blankLineRhythm: false,
};

export function resolveStyle(style?: GenerateStyle): Required<GenerateStyle> {
  return {
    fullDocs: style?.fullDocs ?? DEFAULT_GENERATE_STYLE.fullDocs,
    conventionalOrder: style?.conventionalOrder ?? DEFAULT_GENERATE_STYLE.conventionalOrder,
    blankLineRhythm: style?.blankLineRhythm ?? DEFAULT_GENERATE_STYLE.blankLineRhythm,
  };
}
