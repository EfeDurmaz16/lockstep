// A v1 caller of the native Acme TypeScript SDK (surface-v2). Each line touches one labeled change.
import { AcmeClient, type Bank, type NewWidget, type Payment, type User, type Widget, type WidgetPage } from "__KIT__/sdk/index.ts";

export async function main(): Promise<void> {
  const c = new AcmeClient({ baseUrl: "http://localhost" });
  const page = await c.widgets.list({ limit: 10, status: "archived", q: "x", offset: 5 }); // T05 T06 T07 T08
  const body: WidgetPage = page.body;
  const next: string | undefined = body.next_cursor; // T35
  for await (const row of c.widgets.paginate()) { void row; break; } // T05
  const all = await c.widgets.list().toArray({ limit: 100 }); // T05
  const nw: NewWidget = { name: "n", color: "green", size: 1, description: "d", tags: ["a"] }; // T10 T11 T12 T34 T37
  const w: Widget = await c.widgets.create(nw);
  const created: string = w.created_at; // T19
  const price: number | undefined = w.price; // T15
  const color: string | undefined = w.color; // T38
  const desc: string | undefined = w.description; // T16
  const legacy: string | undefined = w.legacy_code; // T14a
  if (w.state === "deleted") console.log("deleted"); // T21
  await c.widgets.get("id", { "X-Request-Id": "r" }); // T09
  await c.widgets.get("id"); // T09
  await c.widgets.update("id"); // T31
  await c.widgets.update("id", { description: "d" }); // T36
  await c.widgets.delete("id"); // T28
  const evs = await c.widgets.events.list("id"); // T23 T29
  const bank: Bank = { iban: "x" };
  const p: Payment = await c.payments.create({ amount: 5, currency: "EUR", method: bank }); // T22 T25
  const amt: number = p.amount; // T24
  const u: User = await c.users.get("u1"); // T03 T27
  const lc: string | undefined = u.legacy_code; // T14b
  await c.reports.list(); // T04
  await c.legacy.export(); // T01
  await c.notes.create({ text: "t" }); // T40
  void [next, all, created, price, color, desc, legacy, evs, amt, lc];
}
