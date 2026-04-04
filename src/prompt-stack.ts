// Prompt stack — assembles the ecosystem outer shell around agent context

import type { RealitySlice } from './types.js';
import { renderRealitySlice } from './reality.js';

/** Prepend laws and reality slice to an agent's system prompt */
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

/** Prepend laws and reality to a prompt string (for simple prompt calls) */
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
