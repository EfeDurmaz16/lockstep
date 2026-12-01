export declare class Flare {
  constructor(options?: { token?: string });
  deployments: { list(): Promise<{ id: string }[]> };
}
