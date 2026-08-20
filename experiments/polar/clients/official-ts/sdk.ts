import { createPolar } from "@polar-sh/sdk/2026-04";

/**
 * Official Polar TypeScript adapter.
 * This is not a Lockstep-generated Polar SDK.
 * Inspected from @polar-sh/sdk@next 1.0.0-alpha.17:
 * createPolar({ accessToken, environment: "sandbox" })
 * list({ limit, page })
 * get(id) is positional.
 */
export class PolarOfficialTs {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  private readonly polar: ReturnType<typeof createPolar>;

  constructor(options: { baseUrl?: string; token?: string }) {
    this.polar = createPolar({
      accessToken: options.token ?? "",
      environment: "sandbox",
    });
    this.organizations = this.resource(this.polar.organizations);
    this.products = this.resource(this.polar.products);
    this.customers = this.resource(this.polar.customers);
    this.orders = this.resource(this.polar.orders);
    this.subscriptions = this.resource(this.polar.subscriptions);
  }

  organizations: ReturnType<PolarOfficialTs["resource"]>;
  products: ReturnType<PolarOfficialTs["resource"]>;
  customers: ReturnType<PolarOfficialTs["resource"]>;
  orders: ReturnType<PolarOfficialTs["resource"]>;
  subscriptions: ReturnType<PolarOfficialTs["resource"]>;

  private resource(ns: { list: (query?: Record<string, unknown>) => Promise<unknown>; get: (id: string) => Promise<unknown> }) {
    return {
      list: (input: Record<string, unknown> = {}) => ns.list({ limit: input.limit, page: input.page, slug: input.slug }),
      get: (input: { id: string } | string) => ns.get(typeof input === "string" ? input : input.id),
    };
  }
}
