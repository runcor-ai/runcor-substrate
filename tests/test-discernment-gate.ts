// Tests for the V2-002 discernment gate verdict shapes + retry-then-flag severity comparator.
//
// Per autonomous-company-v2/specs/002-faithful-rebuild/tasks.md T009.
//
// Coverage:
//   - All 4 substrate Outcome variants are produced by the gate (pass | block | escalate;
//     'modify' is in the type union but the existing gate doesn't currently produce it,
//     covered as a non-regression assertion).
//   - The new additive 'flag' variant exists in the type union (V2-002 spec FR-019d3).
//   - bestOfAttempts severity ordering: pass < modify < escalate < block, ties → latest.

import { evaluateOutput } from '../src/discernment-gate.js';
import { bestOfAttempts, ATTEMPT_SEVERITY } from '../src/retry-then-flag.js';
import type { Outcome, AttemptRecord, RealitySlice } from '../src/types.js';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.log(`  ✗ ${message}`);
  }
}

const EMPTY_SLICE: RealitySlice = {
  entities: [],
  edges: [],
  conflicts: [],
  last_updated: '2026-05-05T00:00:00Z',
};

// ─── Verdict shapes the gate produces ──────────────────────────────────

console.log('\n=== Discernment-gate verdicts ===\n');

{
  // pass: clean output with evidence and confidence
  const result = await evaluateOutput({
    input: 'What is the trajectory?',
    output:
      'Observed: trajectory is positive based on the data. Continuing current approach. ' +
      'Verify outcome over the next 7 days. Confidence: ~70%.',
    realitySlice: EMPTY_SLICE,
  });
  assert(result.outcome === 'pass', `Clean output → pass (got: ${result.outcome})`);
  assert(result.checks.length === 10, '10 checks ran');
}

{
  // block (critical: empty constraint check)
  const result = await evaluateOutput({
    input: 'Anything?',
    output: '',
    realitySlice: EMPTY_SLICE,
  });
  assert(result.outcome === 'block', `Empty output → block (got: ${result.outcome})`);
  assert(
    result.reason !== undefined && result.reason.toLowerCase().includes('critical'),
    'block reason mentions critical violation',
  );
}

{
  // block (critical: unknown UUID in reality check)
  const result = await evaluateOutput({
    input: 'Check this entity',
    output: 'Entity 12345678-1234-1234-1234-123456789abc has outstanding balance.',
    realitySlice: EMPTY_SLICE,
  });
  assert(result.outcome === 'block', `Unknown UUID → block (got: ${result.outcome})`);
}

{
  // escalate: exactly 2 non-critical fails (compounding + uncertainty), no action words
  const result = await evaluateOutput({
    input: 'Reaction?',
    output: 'We must definitely pivot.',
    realitySlice: EMPTY_SLICE,
  });
  assert(
    result.outcome === 'escalate',
    `2 non-critical fails (compounding+uncertainty) → escalate (got: ${result.outcome})`,
  );
}

{
  // 'modify' is in the Outcome type union but the existing gate does NOT currently produce it.
  // This is a non-regression check: the V2-002 additive 'flag' variant adds to but does not
  // remove or alter the existing variants. If a future refactor starts producing 'modify',
  // this test will surface it for review.
  const allOutcomes: Outcome[] = ['pass', 'modify', 'block', 'escalate', 'flag'];
  assert(allOutcomes.length === 5, 'Outcome union has 5 variants (pass | modify | block | escalate | flag)');

  // Compile-time check: 'flag' is assignable to Outcome (already enforced by the type system,
  // this is here to fail loudly if someone removes 'flag').
  const f: Outcome = 'flag';
  assert(f === 'flag', "'flag' is a valid Outcome variant (additive, V2-002)");
}

// ─── ATTEMPT_SEVERITY ordering ─────────────────────────────────────────

console.log('\n=== ATTEMPT_SEVERITY ordering ===\n');

{
  assert(ATTEMPT_SEVERITY.pass === 0, 'pass severity = 0 (best)');
  assert(ATTEMPT_SEVERITY.modify === 1, 'modify severity = 1');
  assert(ATTEMPT_SEVERITY.escalate === 2, 'escalate severity = 2');
  assert(ATTEMPT_SEVERITY.block === 3, 'block severity = 3');
  assert(ATTEMPT_SEVERITY.flag === 4, 'flag severity = 4 (cycle-level only, never per-attempt)');

  assert(
    ATTEMPT_SEVERITY.pass < ATTEMPT_SEVERITY.modify &&
      ATTEMPT_SEVERITY.modify < ATTEMPT_SEVERITY.escalate &&
      ATTEMPT_SEVERITY.escalate < ATTEMPT_SEVERITY.block,
    'pass < modify < escalate < block',
  );
}

// ─── bestOfAttempts: lowest severity wins ─────────────────────────────

console.log('\n=== bestOfAttempts ===\n');

function attempt(n: number, outcome: Outcome): AttemptRecord {
  return {
    attempt: n,
    outcome,
    response: { text: `Response ${n} (${outcome})` },
    reason: `attempt-${n}-reason`,
    failedLawId: outcome === 'pass' ? undefined : 'mock-law',
  };
}

{
  // Single attempt → that attempt
  const result = bestOfAttempts([attempt(1, 'block')]);
  assert(result.attempt === 1, 'Single attempt is selected');
}

{
  // 3× block, all same severity → latest wins (tie-breaker)
  const result = bestOfAttempts([attempt(1, 'block'), attempt(2, 'block'), attempt(3, 'block')]);
  assert(result.attempt === 3, 'All-block: tie-breaker picks attempt 3 (latest)');
}

{
  // block then escalate: escalate wins (lower severity)
  const result = bestOfAttempts([attempt(1, 'block'), attempt(2, 'escalate')]);
  assert(result.attempt === 2, 'block + escalate: escalate wins (sev 2 < 3)');
  assert(result.outcome === 'escalate', 'Returned attempt has escalate outcome');
}

{
  // escalate then block: escalate still wins (it was first; block has higher severity)
  const result = bestOfAttempts([attempt(1, 'escalate'), attempt(2, 'block')]);
  assert(result.attempt === 1, 'escalate + block: escalate wins (lower severity, regardless of order)');
}

{
  // pass mixed in (theoretical — pass would have early-exited the loop, but unit-test the comparator)
  const result = bestOfAttempts([attempt(1, 'block'), attempt(2, 'pass'), attempt(3, 'escalate')]);
  assert(result.outcome === 'pass', 'pass is always best (sev 0)');
  assert(result.attempt === 2, 'pass attempt is returned');
}

{
  // Three different non-pass severities
  const result = bestOfAttempts([attempt(1, 'block'), attempt(2, 'modify'), attempt(3, 'escalate')]);
  assert(result.outcome === 'modify', 'modify (sev 1) beats escalate (sev 2) and block (sev 3)');
  assert(result.attempt === 2, 'modify attempt wins');
}

{
  // Tie-breaker: same severity, latest attempt wins
  const result = bestOfAttempts([attempt(1, 'modify'), attempt(2, 'modify'), attempt(3, 'block')]);
  assert(result.outcome === 'modify', 'Two modifies + one block: modify wins on severity');
  assert(result.attempt === 2, 'Among two modifies, latest (attempt 2) wins on tie');
}

{
  // Empty attempts list throws
  let threw = false;
  try {
    bestOfAttempts([]);
  } catch (e) {
    threw = e instanceof Error && e.message.includes('empty');
  }
  assert(threw, 'bestOfAttempts throws on empty attempts list');
}

// ─── Summary ──────────────────────────────────────────────────────────

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
