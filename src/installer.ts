// Installer — hooks the ecosystem into the runcor engine's model layer

import type { EcosystemConfig, RealitySlice, DiscernmentResult } from './types.js';
import { getLawsPrompt, loadLaws } from './laws.js';
import { buildRealitySlice } from './reality.js';
import { wrapSystemPrompt } from './prompt-stack.js';
import { evaluateOutput } from './discernment-gate.js';

export interface Ecosystem {
  /** Install on a runcor engine — wraps every LLM call with laws + reality + discernment */
  install(engine: RuncorEngine): void;

  /** Get the compiled laws prompt */
  getLawsPrompt(): string;

  /** Get a reality slice for a given context */
  getReality(context: string): Promise<RealitySlice>;

  /** Evaluate a proposed output through the discernment gate */
  evaluate(input: string, output: string, realitySlice: RealitySlice): Promise<DiscernmentResult>;
}

/** Minimal engine interface — what we need to hook into */
interface RuncorEngine {
  /** The engine's internal model router (we wrap this) */
  modelRouter?: { complete: (...args: unknown[]) => Promise<unknown> };
  /** Event emitter */
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  emit?: (event: string, ...args: unknown[]) => void;
}

/** Create an ecosystem instance */
export function createEcosystem(config: EcosystemConfig): Ecosystem {
  const lawsPrompt = getLawsPrompt(config.lawsPath);
  const laws = loadLaws(config.lawsPath);
  const dataCube = config.dataCube;

  const ecosystem: Ecosystem = {
    install(engine: RuncorEngine): void {
      // Hook into the engine's model layer
      // The ecosystem wraps the model router so every ctx.model.complete() call
      // goes through laws + reality + discernment automatically.

      const originalRouter = engine.modelRouter;
      if (!originalRouter) {
        // If we can't access the model router directly, we hook via events
        // This is a fallback — the primary integration is through the consuming app
        console.warn('[runcor-ecosystem] Could not access engine model router. Use eco.wrapModel() manually.');
        return;
      }

      const originalComplete = originalRouter.complete.bind(originalRouter);

      // Replace the complete method with our wrapped version
      originalRouter.complete = async (...args: unknown[]) => {
        const request = args[0] as Record<string, unknown>;

        // Build reality slice from the prompt/input context
        const context = String(request.prompt || request.systemPrompt || '');
        const realitySlice = await buildRealitySlice(context, dataCube);

        // Wrap the system prompt with laws + reality
        if (request.systemPrompt) {
          request.systemPrompt = wrapSystemPrompt(
            String(request.systemPrompt),
            lawsPrompt,
            realitySlice,
          );
        } else if (request.prompt) {
          // For simple prompt calls, inject into system prompt
          request.systemPrompt = wrapSystemPrompt('', lawsPrompt, realitySlice);
        }

        // Call the original model
        const response = await originalComplete(request) as { text: string };

        // Run discernment gate on the output
        const discernment = await evaluateOutput({
          input: context,
          output: response.text,
          realitySlice,
          config: config.discernment,
        });

        // Emit discernment event if engine supports it
        if (engine.emit) {
          engine.emit('ecosystem:discernment', {
            outcome: discernment.outcome,
            checks: discernment.checks,
            timestamp: new Date(),
          });
        }

        // Handle outcomes
        if (discernment.outcome === 'block') {
          if (engine.emit) engine.emit('ecosystem:blocked', { reason: discernment.reason });
          throw new Error(`[ecosystem] Output blocked: ${discernment.reason}`);
        }

        if (discernment.outcome === 'modify' && discernment.modified) {
          return { ...response, text: discernment.modified };
        }

        if (discernment.outcome === 'escalate') {
          if (engine.emit) engine.emit('ecosystem:escalated', { reason: discernment.reason });
          // Return the output but flag it
          return { ...response, _escalated: true, _escalateReason: discernment.reason };
        }

        return response;
      };
    },

    getLawsPrompt(): string {
      return lawsPrompt;
    },

    async getReality(context: string): Promise<RealitySlice> {
      return buildRealitySlice(context, dataCube);
    },

    async evaluate(input: string, output: string, realitySlice: RealitySlice): Promise<DiscernmentResult> {
      return evaluateOutput({ input, output, realitySlice, config: config.discernment });
    },
  };

  return ecosystem;
}
