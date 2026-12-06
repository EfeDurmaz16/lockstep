// A client that wraps every result as { data, error }, the way resend-node does (Response<T> in its src/interfaces.ts).
export interface ErrorResponse {
  message: string;
  name: string;
}

export type Response<T> = ({ data: T; error: null } | { data: null; error: ErrorResponse }) & { headers: Record<string, string> | null };

export interface Email {
  object: "email";
  id: string;
  scheduled_at: string | null;
}

export declare class Emails {
  get(id: string): Promise<Response<Email>>;
  list(): Promise<Response<{ object: "list"; has_more: boolean; data: Email[] }>>;
}

export declare class Wrapped {
  constructor(key?: string);
  readonly emails: Emails;
}
