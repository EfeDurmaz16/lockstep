export interface PaginationParameters {
  offset?: number;
  limit?: number;
  orderby?: string;
  direction?: "ASC" | "DESC";
}

export interface HistoryOptions {
  action?: string;
  date?: string;
}
