// Retry-then-flag helpers — shared between legacy `createEcosystem` installer (installer.ts)
// and the class-based `SubstrateInstaller` (substrate.ts) per V2-002 T006.
//
// Implements FR-019b–FR-019g from autonomous-company-v2/specs/002-faithful-rebuild/spec.md:
// 3-attempt feedback-driven re-ask loop; on exhaustion writes a `discernment_flag` MemoryNode
// via the injected MemoryRecorder, emits a `discernment_flagged` telemetry event on the engine
// event bus, and returns the best-of-three response. The cycle proceeds with side effects;
// the flag node is the audit trail.

import type {
  Outcome,
  AttemptRecord,
  DiscernmentFlaggedEvent,
  DiscernmentResult,
  RealitySlice,
  MemoryRecorder,
  EcosystemConfig,
} from './types.js';
import { evaluateOutput } from './discernment-gate.js';

/**
 * Substrate-internal severity ordering for best-of-three selection on retry exhaustion.
 * Lower number = better (closer to `pass`). Ties are broken by latest attempt
 * (so the model gets credit for incorporating feedback across re-asks).
 */
export const ATTEMPT_SEVERITY: Record<Outcome, number> = {
  pass: 0,
  modify: 1,
  escalate: 2,
  block: 3,
  flag: 4, // Not produced by the gate per-attempt; used only at cycle level.
};

/** Engine event-bus surface used by the loop. Both `Runcor` and the legacy minimal interface match. */
export interface EngineEmitter {
  emit?: (event: string, ...args: unknown[]) => void;
}

export interface RetryLoopArgs {
  request: Record<string, unknown>;
  originalComplete: (...args: unknown[]) => Promise<unknown>;
  context: string;
  realitySlice: RealitySlice;
  maxAttempts: number;
  memory: MemoryRecorder;
  engine: EngineEmitter;
  discernmentConfig?: EcosystemConfig['discernment'];
}

/**
 * 3-attempt feedback-driven re-ask loop with retry-then-flag exhaustion (V2-002).
 *
 * Algorithm:
 *   - For each attempt 1..N (default N=3):
 *       Inject prior failing-verdict feedback into the request prompt (no-op on attempt 1).
 *       Call originalComplete; run discernment gate on the response.
 *       If verdict = pass: return the response (early exit).
 *       If verdict = escalate: break out of loop (substrate said "stop trying").
 *       If verdict = modify or block: consume retry slot, continue to next attempt.
 *   - After loop exits without a pass: invoke retry-then-flag exhaustion path.
 */
export async function runRetryThenFlagLoop(args: RetryLoopArgs): Promise<unknown> {
  const { request, originalComplete, context, realitySlice, maxAttempts, memory, engine, discernmentConfig } = args;
  const attempts: AttemptRecord[] = [];
  let escalated = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
    });

    if (engine.emit) {
      engine.emit('ecosystem:discernment', {
        outcome: discernment.outcome,
        checks: discernment.checks,
        attempt,
        timestamp: new Date(),
      });
    }

    if (discernment.outcome === 'pass') {
      return response;
    }

    if (discernment.outcome === 'escalate') {
      escalated = true;
      break;
    }

    // modify / block — consume one retry slot and continue. Feedback is injected next iteration.
  }

  return retryThenFlagExhaustion({ attempts, escalated, memory, engine });
}

/**
 * Construct a re-ask request that includes prior failing-verdict feedback.
 * The feedback is prepended to the user prompt (or appended as a new user message in `messages` mode).
 * The system prompt (containing laws + reality) is preserved unchanged.
 */
export function injectReaskFeedback(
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

  if (Array.isArray(next.messages)) {
    const messages = (next.messages as Array<{ role: string; content: string }>).slice();
    messages.push({
      role: 'user',
      content: `${feedbackBlock}(see prior message for the original request)`,
    });
    next.messages = messages;
    return next;
  }

  if (typeof next.prompt === 'string') {
    next.prompt = `${feedbackBlock}${next.prompt}`;
  } else {
    next.prompt = feedbackBlock;
  }
  return next;
}

/**
 * Pick the lowest-severity attempt; ties broken by latest (so the model gets credit for
 * incorporating feedback across re-asks).
 */
export function bestOfAttempts(attempts: AttemptRecord[]): AttemptRecord {
  if (attempts.length === 0) {
    throw new Error('[substrate] bestOfAttempts called with empty attempts list');
  }
  return attempts.reduce((best, cur) => {
    const curSev = ATTEMPT_SEVERITY[cur.outcome] ?? 99;
    const bestSev = ATTEMPT_SEVERITY[best.outcome] ?? 99;
    return curSev <= bestSev ? cur : best;
  });
}

/** Extract the law id of the first failing check, if any. */
export function firstFailingLaw(discernment: DiscernmentResult): string | undefined {
  return discernment.checks.find((c) => !c.passed)?.law;
}

export interface ExhaustionArgs {
  attempts: AttemptRecord[];
  escalated: boolean;
  memory: MemoryRecorder;
  engine: EngineEmitter;
}

/**
 * Retry-then-flag exhaustion path (FR-019c, FR-019d):
 *   1. Pick best-of-three response.
 *   2. Write a `discernment_flag` MemoryNode tagged with the failed-law id.
 *   3. Emit a `discernment_flagged` telemetry event for the dashboard.
 *   4. Return the best-of-three response so the cycle proceeds.
 *
 * The `escalated` flag distinguishes "exhausted retries" (3 attempts of modify/block)
 * from "substrate said stop" (1+ attempts ending in escalate). Both produce a flag node;
 * the `escalated` field is recorded for forensic clarity.
 */
export async function retryThenFlagExhaustion(args: ExhaustionArgs): Promise<unknown> {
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
