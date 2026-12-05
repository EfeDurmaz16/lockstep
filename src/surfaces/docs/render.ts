/**
 * The contract renderer of the docs surface (design-pr7 4.10): kit files from the model and the kit table. Not
 * built yet: stage d1-docs replaces this stub. Until then a generation that selects it stops with a clear
 * error, before anything is written.
 */
import { RendererNotBuilt, type SurfaceRenderer } from "../registry.js";

export function contractRenderer(): SurfaceRenderer {
  return {
    files() {
      throw new RendererNotBuilt("docs", "d1-docs");
    },
    emitted() {
      throw new RendererNotBuilt("docs", "d1-docs");
    },
  };
}
