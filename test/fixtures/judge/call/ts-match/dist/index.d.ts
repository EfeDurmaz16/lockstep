// Fixture: declarations that match test/fixtures/judge/call/pay.yaml.
export interface Billing {
  postal_code?: string;
  country_code?: string;
}
export interface Refund {
  id?: string;
  amount?: number;
}
export interface Payment {
  id: string;
  amount: number;
  currency: string;
  status: "pending" | "captured" | "failed";
  captured?: boolean;
  note?: string | null;
  created_at?: string;
  billing_details?: Billing;
  refunds?: Refund[];
  metadata?: Record<string, string>;
}
export interface PaymentPage {
  data: Payment[];
  has_more: boolean;
  next_cursor?: string | null;
}
export declare class Payments {
  create(body: { amount: number; currency: string }): Promise<Payment>;
  retrieve(id: string): Promise<Payment>;
  list(query?: { cursor?: string; limit?: number }): Promise<PaymentPage>;
  capture(id: string, body?: { amount?: number }): Promise<Payment>;
}
export declare class Pay {
  constructor(options?: { apiKey?: string; baseUrl?: string });
  readonly payments: Payments;
}
