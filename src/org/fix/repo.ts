// Which repository a fix for a finding goes to. `lockstep fix --repo` and the dashboard route each finding by the
// repository of its own surface, so a test for one SDK never lands in another SDK's repository (review R4).
import type { RepoRef } from "../../github/client.js";
import type { OrgInventory, OrgSurface } from "../types.js";

/** The inventory's surface with this id, in any family. */
export function surfaceOf(inventory: OrgInventory, id: string): OrgSurface | undefined {
  for (const family of inventory.apis) for (const surface of family.surfaces) if (surface.id === id) return surface;
  return undefined;
}

/**
 * The repository a finding's surface lives in, when the inventory names one ("<owner>/<repo>"); undefined for a folder
 * typed in the fleet door, which has no owner. `lockstep fix --repo` and the dashboard both route by it.
 */
export function surfaceRepoOf(inventories: ReadonlyArray<OrgInventory>, surface: string): RepoRef | undefined {
  for (const inventory of inventories) {
    const row = surfaceOf(inventory, surface);
    if (row?.repo.owner && row.repo.name) return { owner: row.repo.owner, repo: row.repo.name };
  }
  return undefined;
}

/** Whether two repositories are the same one: GitHub owner and repository names are not case sensitive. */
export function sameRepo(a: RepoRef, b: RepoRef): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}
