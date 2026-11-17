export type MessageStatus = "queued" | "sent" | "failed";

export interface Message {
  id: string;
  to: string;
  subject?: string;
  status: MessageStatus;
  created_at?: string;
}

export interface SendMessageParams {
  to: string;
  subject: string;
  body?: string;
  priority?: "low" | "normal" | "high";
}

export interface ListMessagesParams {
  limit?: number;
  status?: MessageStatus;
}

export declare class Messages {
  send(params: SendMessageParams): Promise<Message>;
  list(params?: ListMessagesParams): Promise<{ data: Message[]; has_more: boolean }>;
  get(messageId: string): Promise<Message>;
  cancel(messageId: string): Promise<Message>;
}

export interface ParcelOptions {
  apiKey?: string;
  baseUrl?: string;
}

export declare class Parcel {
  constructor(options?: ParcelOptions);
  readonly messages: Messages;
}
