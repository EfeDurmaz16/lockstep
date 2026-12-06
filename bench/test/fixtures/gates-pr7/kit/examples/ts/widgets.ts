import type { Fakeco } from "../../sdk/client.js";

export const examples = {
  "widgets.list#minimal": async (client: Fakeco) => {
    // snippet-start:[widgets.list#minimal]
    const page = await client.widgets.list({ per_page: 25 });
    // snippet-end:[widgets.list#minimal]
    return page;
  },
  "widgets.get#minimal": async (client: Fakeco) => {
    // snippet-start:[widgets.get#minimal]
    const widget = await client.widgets.get("wid_123");
    // snippet-end:[widgets.get#minimal]
    return widget;
  },
  "widgets.refund#minimal": async (client: Fakeco) => {
    // snippet-start:[widgets.refund#minimal]
    const refund = await client.widgets.refund("wid_123", { amount: 250 });
    // snippet-end:[widgets.refund#minimal]
    return refund;
  },
  "widgets.delete#minimal": async (client: Fakeco) => {
    // snippet-start:[widgets.delete#minimal]
    await client.widgets.delete("wid_123");
    // snippet-end:[widgets.delete#minimal]
  },
};
