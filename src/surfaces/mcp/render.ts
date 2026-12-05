/**
 * The contract renderer of the mcp surface (design-pr7 4.10): kit files from the model and the kit table. Not
 * built yet: stage m1-mcp-front replaces this stub. Until then a generation that selects it stops with a clear
 * error, before anything is written.
 */
import { RendererNotBuilt, type SurfaceRenderer } from "../registry.js";

export function contractRenderer(): SurfaceRenderer {
  return {
    files() {
      throw new RendererNotBuilt("mcp", "m1-mcp-front");
    },
    emitted() {
      throw new RendererNotBuilt("mcp", "m1-mcp-front");
    },
  };
}
