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
