// Fixture: return types that say nothing (any, unknown, void), an open record, and an envelope
// that shares no name with the schema. None of them can be judged by name.
export declare class Pay {
  readonly payments: {
    create(body: unknown): Promise<any>;
    retrieve(id: string): Promise<unknown>;
    capture(id: string): Promise<void>;
    list(): Promise<{ result: unknown; error: unknown }>;
  };
  readonly ledger: { retrieve(id: string): Promise<Record<string, unknown>> };
}
