// Three real tasks against the Grain seed, imported the way the README says.
import { GrainGeneratedAPISeedClient } from "grain-generated-api-seed";

const client = new GrainGeneratedAPISeedClient({
  baseUrl: process.env.LOCKSTEP_BASE_URL ?? "http://127.0.0.1:8788",
  token: process.env.LOCKSTEP_TOKEN,
});

const catalog = await client.grainResourcesProductcatalogList.list();
const found = await client.grainResourcesProductcatalogSearch.list();
const added = await client.grainResourcesProductcatalogAddtocart.create({
  productId: catalog[0]?.id ?? "list_1",
  quantity: 1,
});

console.log(JSON.stringify({ catalog: catalog.length, search: found.length, cart: added }, null, 2));
