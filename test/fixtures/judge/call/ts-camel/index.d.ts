// Fixture: a camel-case SDK. Every key differs from the wire only by case and "_".
export interface Payment {
  id: string;
  amount: number;
  currency: string;
  status: string;
  captured?: boolean;
  note?: string | null;
  createdAt?: string;
  billingDetails?: { postalCode?: string; countryCode?: string };
  refunds?: Array<{ id?: string; amount?: number }>;
  metadata?: Record<string, string>;
}
export declare class Pay {
  readonly payments: { retrieve(id: string): Promise<Payment> };
}
