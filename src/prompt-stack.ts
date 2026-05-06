// Prompt stack — assembles the ecosystem outer shell around agent context.
//
// Two APIs:
//
// 1. `wrapSystemPrompt` / `wrapPrompt` (legacy, pre-V2-002): hardcoded laws + reality composition.
//    Used by the legacy single-evaluation installer flow. Preserved unchanged for backwards compat.
//
// 2. `PromptStack` class + `PromptLayer` interface (V2-002, T004): pluggable layer registry.
//    Consumers register an ordered array of `PromptLayer` implementations; `assemble()` calls each
//    in turn and joins non-empty contributions with `\n\n---\n\n` separators per
//    specs/002-faithful-rebuild/contracts/prompt-stack-layers.md.
//    Default layer implementations for the substrate-owned layers (laws, reality) are exported
//    as concrete classes; consumers (V2) provide their own implementations for the cognitive layers
//    (drives, goals, identity, capabilities, memory_recall).

import type { RealitySlice, PromptLayer, LayerContext } from './types.js';
import { renderRealitySlice } from './reality.js';

// ─── Legacy API (preserved for backwards compat) ─────────────────────────────

/** Prepend laws and reality slice to an agent's system prompt (legacy). */
export function wrapSystemPrompt(
  agentSystemPrompt: string | undefined,
  lawsPrompt: string,
  realitySlice: RealitySlice,
): string {
  const parts: string[] = [];

  // Layer 1: Laws (outermost, cached, ~120 tokens)
  parts.push(lawsPrompt);
  parts.push('');

  // Layer 2: Reality slice (per call, ~200-500 tokens)
  parts.push(renderRealitySlice(realitySlice));
  parts.push('');

  // Layers 3-6: Agent's own context (passed through unchanged)
  if (agentSystemPrompt) {
    parts.push(agentSystemPrompt);
  }

  return parts.join('\n');
}

/** Prepend laws and reality to a prompt string (for simple prompt calls; legacy). */
export function wrapPrompt(
  agentPrompt: string | undefined,
  lawsPrompt: string,
  realitySlice: RealitySlice,
): string {
  if (!agentPrompt) return agentPrompt ?? '';

  // For prompt-style calls, prepend reality context
  const realityText = renderRealitySlice(realitySlice);
  return `${realityText}\n\n---\n\n${agentPrompt}`;
}

// ─── Pluggable layer API (V2-002, T004) ──────────────────────────────────────

/**
 * Separator between non-empty layer contributions when assembling a prompt.
 * Per specs/002-faithful-rebuild/contracts/prompt-stack-layers.md.
 */
export const LAYER_SEPARATOR = '\n\n---\n\n';

/**
 * Composable prompt-assembly registry. Holds an ordered list of `PromptLayer` implementations
 * and assembles them deterministically per call.
 *
 * Usage (typically via `Substrate` factory in V2; standalone usage shown for tests):
 * ```ts
 * const stack = new PromptStack([
 *   new LawsLayer(lawsPrompt),
 *   new RealityLayer(),
 *   // V2-side layers: DrivesLayer, GoalsLayer, IdentityLayer, CapabilitiesLayer, MemoryRecallLayer
 * ]);
 * const assembled = stack.assemble(layerContext);
 * ```
 */
export class PromptStack {
  private readonly layers: ReadonlyArray<PromptLayer>;

  constructor(layers: PromptLayer[]) {
    // Defensive copy so external mutations of the input array don't change layer order at runtime.
    this.layers = layers.slice();
  }

  /**
   * Render every layer in registration order; drop empty contributions; join with `LAYER_SEPARATOR`.
   * `null` and empty-string returns are both treated as "empty layer — skip this cycle."
   */
  assemble(context: LayerContext): string {
    const blocks: string[] = [];
    for (const layer of this.layers) {
      const rendered = layer.render(context);
      if (rendered !== null && rendered !== undefined && rendered.trim() !== '') {
        blocks.push(rendered);
      }
    }
    return blocks.join(LAYER_SEPARATOR);
  }

  /**
   * Names of all registered layers, in registration order. Used for telemetry
   * (`prompt_assembled` event, FR-030) so observers can see which layers participated.
   */
  layerNames(): string[] {
    return this.layers.map((l) => l.name);
  }

  /**
   * Names of layers that produced a non-empty contribution for the given context.
   * Useful for cycle-0 contract verification (FR-076b empty-MemoryRecall) and telemetry.
   */
  nonEmptyLayerNames(context: LayerContext): string[] {
    const names: string[] = [];
    for (const layer of this.layers) {
      const rendered = layer.render(context);
      if (rendered !== null && rendered !== undefined && rendered.trim() !== '') {
        names.push(layer.name);
      }
    }
    return names;
  }
}

// ─── Default layer implementations (substrate-owned: laws + reality) ────────

/**
 * Renders the cached laws prompt as the outermost prompt layer.
 * Always non-empty (the 10 Laws are required for every call per Principle V).
 */
export class LawsLayer implements PromptLayer {
  readonly name = 'laws';
  constructor(private readonly lawsPrompt: string) {}

  render(_context: LayerContext): string {
    return this.lawsPrompt;
  }
}

/**
 * Renders the data-cube reality slice. Returns `null` when the slice is empty
 * (cycle 0 always; later cycles when the cube has no entities matching the cycle's context).
 */
export class RealityLayer implements PromptLayer {
  readonly name = 'reality';

  render(context: LayerContext): string | null {
    const slice = context.realitySlice;
    if (!slice || slice.entities.length === 0) {
      return null;
    }
    return renderRealitySlice(slice);
  }
}
