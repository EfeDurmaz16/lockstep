/**
 * The contract renderer of the cli surface (design-pr7 4.10): kit files from the model and the kit table. Not
 * built yet: stage c1-cli-front replaces this stub. Until then a generation that selects it stops with a clear
 * error, before anything is written.
 */
import { RendererNotBuilt, type SurfaceRenderer } from "../registry.js";

export function contractRenderer(): SurfaceRenderer {
  return {
    files() {
      throw new RendererNotBuilt("cli", "c1-cli-front");
    },
    emitted() {
      throw new RendererNotBuilt("cli", "c1-cli-front");
    },
  };
}
