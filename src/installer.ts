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
  Outcome,
  AttemptRecord,
  DiscernmentFlaggedEvent,
  MemoryRecorder,
} from './types.js';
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

// ─────────────────────────────────────────────────────────────────────────
// Retry-then-flag implementation (V2-002, FR-019b–FR-019g)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Substrate-internal severity ordering for best-of-three selection on retry exhaustion.
 * Lower number = better (closer to `pass`). Ties are broken by latest attempt
 * (so the model gets credit for incorporating feedback).
 */
const ATTEMPT_SEVERITY: Record<Outcome, number> = {
  pass: 0,
  modify: 1,
  escalate: 2,
  block: 3,
  flag: 4, // Not produced by the gate per-attempt; used only at cycle level.
};

interface RetryLoopArgs {
  request: Record<string, unknown>;
  originalComplete: (...args: unknown[]) => Promise<unknown>;
  context: string;
  realitySlice: RealitySlice;
  maxAttempts: number;
  memory: MemoryRecorder;
  engine: { emit?: (event: string, ...args: unknown[]) => void };
  discernmentConfig?: EcosystemConfig['discernment'];
}

async function runRetryThenFlagLoop(args: RetryLoopArgs): Promise<unknown> {
  const { request, originalComplete, context, realitySlice, maxAttempts, memory, engine, discernmentConfig } = args;
  const attempts: AttemptRecord[] = [];

  let escalated = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // On retries (attempts 2+), inject feedback from prior attempt into the request prompt
    const requestForAttempt =
      attempts.length > 0 ? injectReaskFeedback(request, attempts[attempts.length - 1]) : request;

    const response = (await originalComplete(requestForAttempt)) as { text: string };

    const discernment = await evaluateOutput({
      input: context,
      output: response.text,
      realitySlice,
      config: discernmentConfig,
    });

    const failedLawId = firstFailingLaw(discernment);

    attempts.push({
      attempt,
      outcome: discernment.outcome,
      response,
      reason: discernment.reason,
      failedLawId,
      // Token count not exposed by ModelComplete interface; left undefined.
      // Engine-level telemetry (cost:request) supplies per-call token counts.
    });

    if (engine.emit) {
      engine.emit('ecosystem:discernment', {
        outcome: discernment.outcome,
        checks: discernment.checks,
        attempt,
        timestamp: new Date(),
      });
    }

    // Pass — return immediately. No flag, no retry consumed beyond what already ran.
    if (discernment.outcome === 'pass') {
      return response;
    }

    // Escalate — terminate retry loop on first occurrence (FR-019d3).
    // Substrate is signalling "stop trying, this needs flagging."
    if (discernment.outcome === 'escalate') {
      escalated = true;
      break;
    }

    // modify / block — consume one retry slot and continue. Feedback will be injected next iteration.
    // Substrate's `modify` is treated as a retry signal here (not a rewrite) to avoid bypassing
    // Principle V (substrate must not edit agent output). FR-019d3 maps modify → re-ask in V2.
  }

  // Loop exhausted (3 attempts of modify/block) OR escalated. Write flag MemoryNode, emit event,
  // return best-of-three response.
  return retryThenFlagExhaustion({
    attempts,
    escalated,
    memory,
    engine,
  });
}

/**
 * Construct a re-ask request that includes prior failing-verdict feedback.
 * The feedback is prepended to the user prompt (or appended as a new user message in `messages` mode).
 * The system prompt (containing laws + reality) is preserved unchanged.
 */
function injectReaskFeedback(
  request: Record<string, unknown>,
  prior: AttemptRecord,
): Record<string, unknown> {
  const failedLaw = prior.failedLawId ?? 'unknown';
  const reasonText = prior.reason ?? `Discernment outcome: ${prior.outcome}`;

  const feedbackBlock =
    `[PREVIOUS ATTEMPT FEEDBACK — attempt ${prior.attempt}]\n` +
    `Your prior response failed law: ${failedLaw}\n` +
    `Reason: ${reasonText}\n` +
    `Please revise your response to address this.\n\n` +
    `[ORIGINAL REQUEST]\n`;

  const next = { ...request };

  // messages mode: append a new user message with feedback + original prompt context
  if (Array.isArray(next.messages)) {
    const messages = (next.messages as Array<{ role: string; content: string }>).slice();
    messages.push({
      role: 'user',
      content: `${feedbackBlock}(see prior message for the original request)`,
    });
    next.messages = messages;
    return next;
  }

  // prompt mode: prepend feedback to the existing user prompt
  if (typeof next.prompt === 'string') {
    next.prompt = `${feedbackBlock}${next.prompt}`;
  } else {
    // No prompt or messages — feedback becomes the prompt itself (degenerate case)
    next.prompt = feedbackBlock;
  }
  return next;
}

/**
 * Pick the lowest-severity attempt; ties broken by latest (so the model gets credit for
 * incorporating feedback across re-asks).
 */
function bestOfAttempts(attempts: AttemptRecord[]): AttemptRecord {
  if (attempts.length === 0) {
    throw new Error('[substrate] bestOfAttempts called with empty attempts list');
  }
  return attempts.reduce((best, cur) => {
    const curSev = ATTEMPT_SEVERITY[cur.outcome] ?? 99;
    const bestSev = ATTEMPT_SEVERITY[best.outcome] ?? 99;
    // <= ensures ties favor the later attempt (cur was iterated after best)
    return curSev <= bestSev ? cur : best;
  });
}

/** Extract the law id of the first failing check, if any. */
function firstFailingLaw(discernment: DiscernmentResult): string | undefined {
  return discernment.checks.find((c) => !c.passed)?.law;
}

interface ExhaustionArgs {
  attempts: AttemptRecord[];
  escalated: boolean;
  memory: MemoryRecorder;
  engine: { emit?: (event: string, ...args: unknown[]) => void };
}

/**
 * Retry-then-flag exhaustion path:
 *   1. Pick best-of-three response.
 *   2. Write a `discernment_flag` MemoryNode tagged with the failed-law id.
 *   3. Emit a `discernment_flagged` telemetry event for the dashboard.
 *   4. Return the best-of-three response so the cycle proceeds.
 *
 * The `escalated` flag distinguishes "exhausted retries" (3 attempts of modify/block)
 * from "substrate said stop" (1+ attempts ending in escalate). Both produce a flag node;
 * the `escalated` field is recorded for forensic clarity.
 */
async function retryThenFlagExhaustion(args: ExhaustionArgs): Promise<unknown> {
  const { attempts, escalated, memory, engine } = args;

  const best = bestOfAttempts(attempts);
  const lastAttempt = attempts[attempts.length - 1];
  const failedLawId = lastAttempt.failedLawId ?? best.failedLawId ?? 'unknown';

  const flagContent = JSON.stringify({
    failedLaw: { id: failedLawId, reason: lastAttempt.reason ?? 'Unspecified' },
    finalResponse: lastAttempt.response.text,
    returnedResponse: best.response.text,
    attempts: attempts.map((a) => ({
      attempt: a.attempt,
      outcome: a.outcome,
      reason: a.reason,
      failedLawId: a.failedLawId,
      tokens: a.tokens,
      // Truncate response text in the audit trail to keep the MemoryNode size reasonable
      response: a.response.text.slice(0, 2000),
    })),
    escalated,
  });

  let flagNodeId: string | undefined;
  try {
    const recordResult = (await memory.record(flagContent, {
      tags: ['discernment_flag', `law:${failedLawId}`],
      R: 0.8,
      source: 'runcor-substrate.installer.retryThenFlagExhaustion',
    })) as { nodeId?: string } | undefined;
    flagNodeId = recordResult?.nodeId;
  } catch (err) {
    // Flag-write failure is non-fatal — emit a degraded-state event, still return best-of-three.
    if (engine.emit) {
      engine.emit('ecosystem:flag_write_failed', {
        error: err instanceof Error ? err.message : String(err),
        attempts: attempts.length,
      });
    }
  }

  const eventPayload: DiscernmentFlaggedEvent = {
    attempts,
    flagNodeId,
    failedLawId,
    returnedResponse: best.response.text,
  };
  if (engine.emit) {
    engine.emit('ecosystem:discernment_flagged', eventPayload);
  }

  // Return best-of-three so the cycle proceeds (FR-019d). Side effects commit on this response.
  // Add a non-enumerable marker so V2's CycleRecord builder can detect that this cycle was flagged
  // even without subscribing to the event. The marker does NOT alter the response text.
  return {
    ...best.response,
    _discernmentFlag: {
      flagNodeId,
      failedLawId,
      attemptsCount: attempts.length,
      escalated,
    },
  };
}
