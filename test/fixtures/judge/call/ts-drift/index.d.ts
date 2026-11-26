// Fixture: the Payment type lacks `currency` (declared and required in pay.yaml), names
// `created_at` as `createdAt`, and its Billing lacks `postal_code` at the second level.
export interface Billing {
  country_code?: string;
}
export interface Payment {
  id: string;
  amount: number;
  status: "pending" | "captured" | "failed";
  captured?: boolean;
  note?: string | null;
  createdAt?: string;
  billing_details?: Billing;
  refunds?: Array<{ id?: string; amount?: number }>;
  metadata?: Record<string, string>;
  /** The SDK's own members are not response fields. */
  _raw?: unknown;
  refresh(): Promise<Payment>;
}
export declare class Payments {
  retrieve(id: string): Promise<Payment>;
  list(): Promise<{ data: Payment[]; has_more: boolean; next_cursor?: string | null }>;
}
export default class Pay {
  readonly payments: Payments;
}
