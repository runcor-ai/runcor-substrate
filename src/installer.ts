// Installer — hooks the ecosystem into the runcor engine's model layer.
//
// Two install modes (selected by whether `config.memory` is provided):
//
// 1. Legacy (pre-V2-002): single-evaluation flow. block→throw, modify→rewrite, escalate→tag.
//    Used by existing substrate consumers; preserves backwards compat.
//
// 2. Retry-then-flag (V2-002, FR-019b–FR-019g): 3-attempt feedback-driven re-ask loop.
//    On each non-pass verdict, prior verdict is appended to the next attempt's prompt as feedback.
//    `escalate` terminates the loop immediately on first occurrence (substrate says "stop trying").
//    `block` and `modify` consume one of 3 attempts. After exhaustion, the substrate writes a
//    `discernment_flag` MemoryNode via the injected MemoryRecorder, emits a `discernment_flagged`
//    telemetry event, and returns the best-of-three response (lowest-severity attempt; ties → latest).
//    The cycle proceeds normally — no exception is thrown. The flag node is the audit trail.

import type {
  EcosystemConfig,
  RealitySlice,
  DiscernmentResult,
} from './types.js';
import { getLawsPrompt, loadLaws } from './laws.js';
import { buildRealitySlice } from './reality.js';
import { wrapSystemPrompt } from './prompt-stack.js';
import { evaluateOutput } from './discernment-gate.js';
import { runRetryThenFlagLoop } from './retry-then-flag.js';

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
      const memory = config.memory;
      const maxAttempts = Math.max(1, config.maxAttempts ?? 3);

      // Replace the complete method with our wrapped version
      originalRouter.complete = async (...args: unknown[]) => {
        const request = args[0] as Record<string, unknown>;

        // Build reality slice from the prompt/input context
        const context = String(request.prompt || request.systemPrompt || '');
        const realitySlice = await buildRealitySlice(context, dataCube);

        // Wrap the system prompt with laws + reality (single time — same prompt across retries)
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

        // ── Retry-then-flag mode (V2-002) ──
        // Engaged when a MemoryRecorder is configured. 3-attempt loop with feedback re-ask;
        // on exhaustion, write flag MemoryNode + emit telemetry + return best-of-three.
        if (memory) {
          return runRetryThenFlagLoop({
            request,
            originalComplete,
            context,
            realitySlice,
            maxAttempts,
            memory,
            engine,
            discernmentConfig: config.discernment,
          });
        }

        // ── Legacy single-evaluation mode (pre-V2-002 consumers) ──
        // No retry, no flag node. Preserves backwards compat for substrate consumers
        // that haven't upgraded to provide a memory recorder.
        const response = await originalComplete(request) as { text: string };

        const discernment = await evaluateOutput({
          input: context,
          output: response.text,
          realitySlice,
          config: config.discernment,
        });

        if (engine.emit) {
          engine.emit('ecosystem:discernment', {
            outcome: discernment.outcome,
            checks: discernment.checks,
            timestamp: new Date(),
          });
        }

        if (discernment.outcome === 'block') {
          if (engine.emit) engine.emit('ecosystem:blocked', { reason: discernment.reason });
          throw new Error(`[ecosystem] Output blocked: ${discernment.reason}`);
        }

        if (discernment.outcome === 'modify' && discernment.modified) {
          return { ...response, text: discernment.modified };
        }

        if (discernment.outcome === 'escalate') {
          if (engine.emit) engine.emit('ecosystem:escalated', { reason: discernment.reason });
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
