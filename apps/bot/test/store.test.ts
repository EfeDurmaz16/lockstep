import { describe, expect, it } from "vitest";
import { BotStore, MemoryStore } from "../src/store.js";

describe("replay claims", () => {
  it("claims a delivery once and rejects the same id or the same body again", async () => {
    const store = new BotStore(new MemoryStore(() => 1000));
    expect(await store.claimDelivery("delivery-a", "body-hash-1", 3600)).toBe("claimed");
    expect(await store.claimDelivery("delivery-a", "body-hash-2", 3600)).toBe("duplicate");
    expect(await store.claimDelivery("delivery-b", "body-hash-1", 3600)).toBe("duplicate");
  });

  it("forgets a claim after its TTL and after an explicit release", async () => {
    const clock = { now: 1000 };
    const store = new BotStore(new MemoryStore(() => clock.now));
    await store.claimDelivery("delivery-a", "body-hash-1", 3600);
    clock.now += 3601;
    expect(await store.claimDelivery("delivery-a", "body-hash-1", 3600)).toBe("claimed");
    await store.releaseDelivery("delivery-a", "body-hash-1");
    expect(await store.claimDelivery("delivery-a", "body-hash-1", 3600)).toBe("claimed");
  });

  it("refuses a TTL that Workers KV would refuse", async () => {
    await expect(new MemoryStore().put("k", "v", { expirationTtl: 30 })).rejects.toThrow(RangeError);
  });

  it("indexes runs case-insensitively by repository", async () => {
    const store = new BotStore(new MemoryStore());
    await store.indexRun("Acme/SDK-Python", 42, "push-1-abc");
    expect(await store.dispatchForRun("acme/sdk-python", 42)).toBe("push-1-abc");
    expect(await store.dispatchForRun("acme/sdk-python", 43)).toBeNull();
  });
});
