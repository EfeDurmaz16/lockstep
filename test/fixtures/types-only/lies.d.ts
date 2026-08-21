export interface ActionSearchSource {
  type: "url";
  url: string;
  name?: string;
}

export interface UsageResponse {
  usage: {
    total_tokens: number;
  };
}

export interface Discount {
  id: string;
}

export interface PromptCacheRetention {
  prompt_cache_retention: "in-memory";
}

export interface FunctionCallOutput {
  output: string;
}

export interface McpCall {
  type: "mcp_call";
  id: string;
}

export interface ImageModel {
  model: "gpt-image-1" | "dall-e-3";
}

export interface PullsUpdate {
  data: never;
}

export interface PullRequestLabel {
  description: string;
}
