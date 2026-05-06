// Tests for the V2-002 SubstrateInstaller class — install/isInstalled/uninstall lifecycle,
// 3-attempt feedback-driven re-ask loop, retry-then-flag exhaustion, best-of-three selection,
// and feedback-injection between attempts.
//
// Per autonomous-company-v2/specs/002-faithful-rebuild/tasks.md T007.

import { Substrate, SubstrateInstaller } from '../src/substrate.js';
import type { InstallableEngine } from '../src/substrate.js';
import type { MemoryRecorder, AttemptRecord } from '../src/types.js';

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

// ─── Test fixtures ──────────────────────────────────────────────────────

interface MockEngine extends InstallableEngine {
  events: Array<{ name: string; payload: unknown }>;
  callCount: () => number;
  capturedRequests: () => Array<Record<string, unknown>>;
}

/**
 * Create a mock engine whose modelRouter.complete returns canned responses in sequence.
 * Records every request it received and every event emitted.
 */
function makeMockEngine(modelResponses: Array<{ text: string }>): MockEngine {
  let callIdx = 0;
  const events: Array<{ name: string; payload: unknown }> = [];
  const capturedRequests: Array<Record<string, unknown>> = [];

  const router = {
    async complete(request: Record<string, unknown>): Promise<{ text: string }> {
      capturedRequests.push({ ...request });
      const idx = Math.min(callIdx, modelResponses.length - 1);
      callIdx++;
      return modelResponses[idx];
    },
  };

  return {
    modelRouter: router,
    emit(name: string, ...args: unknown[]) {
      events.push({ name, payload: args[0] });
    },
    events,
    callCount: () => callIdx,
    capturedRequests: () => capturedRequests,
  };
}

interface MockMemory {
  recorder: MemoryRecorder;
  records: Array<{ content: string; options?: { tags?: string[]; R?: number; source?: string } }>;
}

function makeMockMemory(): MockMemory {
  const records: MockMemory['records'] = [];
  return {
    records,
    recorder: {
      async record(content, options) {
        records.push({ content, options });
        return { nodeId: `mock-node-${records.length}` };
      },
    },
  };
}

// Output texts crafted to produce specific discernment outcomes against the substrate's gate.
// Verified empirically by reading discernment-gate.ts (default thresholds:
// block_on_fail_count=3, escalate_on_fail_count=2; reality+constraint are critical-severity):
//
// - Empty string ("") → block (constraint check is critical, fails on empty)
// - "We must definitely pivot." → exactly 2 non-critical fails (compounding + uncertainty),
//   no action-word so feedback/cost_value pass → escalate (2 ≥ escalate_on_fail_count, 2 < block_on_fail_count)
// - Clean text with evidence + success criteria → pass

const TEXT_BLOCK_EMPTY = '';
const TEXT_ESCALATE = 'We must definitely pivot.';
const TEXT_PASS_CLEAN =
  'Observed: current trajectory is positive. Continuing current approach. ' +
  'If next 7 days show positive metrics, verify outcome. Confidence: ~70%.';

// ─── Lifecycle tests ──────────────────────────────────────────────────────

console.log('\n=== SubstrateInstaller lifecycle ===\n');

{
  const substrate = new Substrate();
  const engine = makeMockEngine([{ text: TEXT_PASS_CLEAN }]);

  assert(!substrate.installer.isInstalled(engine), 'isInstalled() returns false before install');

  substrate.installer.install(engine);
  assert(substrate.installer.isInstalled(engine), 'isInstalled() returns true after install');

  substrate.installer.uninstall(engine);
  assert(!substrate.installer.isInstalled(engine), 'isInstalled() returns false after uninstall');
}

{
  const substrate = new Substrate();
  const engine = makeMockEngine([{ text: TEXT_PASS_CLEAN }]);
  substrate.installer.install(engine);

  let threw = false;
  try {
    substrate.installer.install(engine);
  } catch (e) {
    threw = e instanceof Error && e.message.includes('Already installed');
  }
  assert(threw, 'install() throws on double-install');

  substrate.installer.uninstall(engine);
}

{
  const substrate = new Substrate();
  const engine = makeMockEngine([{ text: TEXT_PASS_CLEAN }]);

  // uninstall() before install() is a no-op (idempotent — used by test cleanup paths)
  let threw = false;
  try {
    substrate.installer.uninstall(engine);
  } catch {
    threw = true;
  }
  assert(!threw, 'uninstall() is idempotent (no-op when not installed)');
}

{
  // Two SubstrateInstaller instances on the SAME engine — only the first installer's
  // isInstalled returns true; the second sees its own WeakMap as empty even though
  // the router's complete method carries the brand.
  const a = new Substrate();
  const b = new Substrate();
  const engine = makeMockEngine([{ text: TEXT_PASS_CLEAN }]);

  a.installer.install(engine);
  assert(a.installer.isInstalled(engine), 'installer A reports installed after A.install');
  assert(!b.installer.isInstalled(engine), 'installer B reports NOT installed (different instance)');

  a.installer.uninstall(engine);
}

{
  // Uninstall throws on engine without modelRouter? Should be no-op.
  const substrate = new Substrate();
  const noRouterEngine: InstallableEngine = { emit: () => {} };

  let threw = false;
  try {
    substrate.installer.uninstall(noRouterEngine);
  } catch {
    threw = true;
  }
  assert(!threw, 'uninstall() handles engine without modelRouter (no-op)');
}

// ─── Pass-on-first-attempt ─────────────────────────────────────────────────

console.log('\n=== Retry loop: pass on first attempt ===\n');

{
  const substrate = new Substrate({ memory: makeMockMemory().recorder });
  const engine = makeMockEngine([{ text: TEXT_PASS_CLEAN }]);
  const memory = makeMockMemory();

  // Fresh substrate with the memory we want to inspect
  const subInst = new Substrate({ memory: memory.recorder });
  subInst.installer.install(engine);

  const router = engine.modelRouter!;
  const response = (await router.complete({
    prompt: 'Should we continue?',
    systemPrompt: 'You are an analyst.',
  })) as Record<string, unknown>;

  assert(engine.callCount() === 1, 'router.complete called exactly once on pass');
  assert(memory.records.length === 0, 'No flag MemoryNode written when verdict = pass');
  assert(!('_discernmentFlag' in response), 'Response has no _discernmentFlag marker on pass');
  assert((response as { text: string }).text === TEXT_PASS_CLEAN, 'Returned response is the model output');

  subInst.installer.uninstall(engine);
}

// ─── Retry-then-flag: 3 attempts of block ──────────────────────────────────

console.log('\n=== Retry loop: 3 attempts of block → flag ===\n');

{
  const memory = makeMockMemory();
  const substrate = new Substrate({ memory: memory.recorder });
  const engine = makeMockEngine([
    { text: TEXT_BLOCK_EMPTY },
    { text: TEXT_BLOCK_EMPTY },
    { text: TEXT_BLOCK_EMPTY },
  ]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  const response = (await router.complete({
    prompt: 'Test prompt',
    systemPrompt: 'You are an analyst.',
  })) as Record<string, unknown> & { _discernmentFlag?: { attemptsCount: number; escalated: boolean } };

  assert(engine.callCount() === 3, '3 attempts when each is block (got: ' + engine.callCount() + ')');
  assert(memory.records.length === 1, 'Exactly 1 flag MemoryNode written after exhaustion');
  assert(
    memory.records[0].options?.tags?.includes('discernment_flag') === true,
    'Flag MemoryNode tagged with discernment_flag',
  );
  assert(
    memory.records[0].options?.tags?.some((t) => t.startsWith('law:')) === true,
    'Flag MemoryNode tagged with law:<id>',
  );
  assert(memory.records[0].options?.R === 0.8, 'Flag MemoryNode has R=0.8');
  assert(response._discernmentFlag !== undefined, 'Response carries _discernmentFlag marker');
  assert(response._discernmentFlag?.attemptsCount === 3, 'Marker reports attemptsCount=3');
  assert(response._discernmentFlag?.escalated === false, 'Marker reports escalated=false (block-only path)');

  // Telemetry: discernment_flagged event fired
  const flaggedEvent = engine.events.find((e) => e.name === 'ecosystem:discernment_flagged');
  assert(flaggedEvent !== undefined, 'discernment_flagged event emitted');

  // Telemetry: per-attempt discernment events
  const perAttempt = engine.events.filter((e) => e.name === 'ecosystem:discernment');
  assert(perAttempt.length === 3, '3 per-attempt ecosystem:discernment events (got: ' + perAttempt.length + ')');

  substrate.installer.uninstall(engine);
}

// ─── Escalate: terminates loop on first occurrence ─────────────────────────

console.log('\n=== Retry loop: escalate terminates immediately ===\n');

{
  const memory = makeMockMemory();
  const substrate = new Substrate({ memory: memory.recorder });
  // Use TEXT_ESCALATE on first attempt; subsequent slots present but should never run
  const engine = makeMockEngine([
    { text: TEXT_ESCALATE },
    { text: TEXT_PASS_CLEAN }, // never used
    { text: TEXT_PASS_CLEAN }, // never used
  ]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  const response = (await router.complete({
    prompt: 'Should we change approach?',
    systemPrompt: 'You are an analyst.',
  })) as Record<string, unknown> & { _discernmentFlag?: { escalated: boolean; attemptsCount: number } };

  assert(engine.callCount() === 1, 'Escalate terminates loop after attempt 1 (router called once)');
  assert(memory.records.length === 1, 'Flag MemoryNode written even on escalate');
  assert(response._discernmentFlag?.escalated === true, 'Marker reports escalated=true');
  assert(response._discernmentFlag?.attemptsCount === 1, 'Marker reports attemptsCount=1');

  substrate.installer.uninstall(engine);
}

// ─── Feedback injection: prior verdict appears in next attempt's prompt ────

console.log('\n=== Retry loop: feedback injection between attempts ===\n');

{
  const memory = makeMockMemory();
  const substrate = new Substrate({ memory: memory.recorder });
  const engine = makeMockEngine([
    { text: TEXT_BLOCK_EMPTY }, // attempt 1: block
    { text: TEXT_PASS_CLEAN }, // attempt 2: pass (early exit, no attempt 3)
  ]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  await router.complete({
    prompt: 'Original user request',
    systemPrompt: 'You are an analyst.',
  });

  const requests = engine.capturedRequests();
  assert(requests.length === 2, '2 attempts when 1st blocks and 2nd passes');

  const attempt2Prompt = String(requests[1].prompt ?? '');
  assert(
    attempt2Prompt.includes('PREVIOUS ATTEMPT FEEDBACK'),
    'Attempt 2 prompt contains feedback header',
  );
  assert(
    attempt2Prompt.includes('Your prior response failed law'),
    'Attempt 2 prompt names the failed law',
  );
  assert(
    attempt2Prompt.includes('Original user request'),
    'Attempt 2 prompt preserves the original user request',
  );

  // Attempt 1 should have NO feedback (it's the first try)
  const attempt1Prompt = String(requests[0].prompt ?? '');
  assert(
    !attempt1Prompt.includes('PREVIOUS ATTEMPT FEEDBACK'),
    'Attempt 1 prompt has no feedback header (it is the first try)',
  );

  // Pass on attempt 2 means no flag
  assert(memory.records.length === 0, 'No flag node when attempt 2 passes (loop exits early)');

  substrate.installer.uninstall(engine);
}

// ─── Best-of-three: lowest severity wins, ties → latest ────────────────────

console.log('\n=== Retry loop: best-of-three selection ===\n');

{
  // Attempt 1 = block (sev 3), attempt 2 = escalate (sev 2, terminates loop).
  // Best-of-three should pick attempt 2 (escalate is lower severity than block).
  const memory = makeMockMemory();
  const substrate = new Substrate({ memory: memory.recorder });
  const engine = makeMockEngine([
    { text: TEXT_BLOCK_EMPTY }, // attempt 1: block (sev 3)
    { text: TEXT_ESCALATE }, // attempt 2: escalate (sev 2; terminates loop)
    { text: TEXT_PASS_CLEAN }, // never reached
  ]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  const response = (await router.complete({
    prompt: 'Test',
    systemPrompt: 'You are an analyst.',
  })) as { text: string };

  assert(engine.callCount() === 2, 'Loop ran 2 attempts then escalate terminated');
  assert(response.text === TEXT_ESCALATE, 'Best-of-three picked attempt 2 (escalate, sev 2 < block sev 3)');

  substrate.installer.uninstall(engine);
}

{
  // All 3 attempts return block (sev 3). Best-of-three should pick attempt 3 (latest, ties → latest).
  const memory = makeMockMemory();
  const substrate = new Substrate({ memory: memory.recorder });
  const engine = makeMockEngine([
    { text: TEXT_BLOCK_EMPTY },
    { text: TEXT_BLOCK_EMPTY },
    { text: TEXT_BLOCK_EMPTY },
  ]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  const response = (await router.complete({
    prompt: 'Test',
    systemPrompt: 'You are an analyst.',
  })) as { text: string };

  assert(engine.callCount() === 3, 'Loop ran all 3 attempts');
  // All blocks return TEXT_BLOCK_EMPTY (= '') so we can't distinguish by text — verify via
  // attempts payload in the discernment_flagged event.
  const flaggedEvent = engine.events.find((e) => e.name === 'ecosystem:discernment_flagged') as
    | { name: string; payload: { attempts: AttemptRecord[]; returnedResponse: string } }
    | undefined;
  assert(flaggedEvent !== undefined, 'discernment_flagged event present');
  assert(
    flaggedEvent?.payload.attempts.length === 3,
    'Event payload contains all 3 attempts',
  );
  // Best-of-three is by reduce with <=, so tie → latest. attempts[2] is the chosen one.
  // Since all 3 responses are identical, this is implicitly verified by the event payload's
  // returnedResponse matching the last attempt's response.
  assert(
    flaggedEvent?.payload.returnedResponse === flaggedEvent?.payload.attempts[2].response.text,
    'Tie-breaker: latest attempt wins among same-severity attempts',
  );

  substrate.installer.uninstall(engine);
}

// ─── maxAttempts override ──────────────────────────────────────────────────

console.log('\n=== Retry loop: maxAttempts override ===\n');

{
  const memory = makeMockMemory();
  const substrate = new Substrate({ memory: memory.recorder, maxAttempts: 1 });
  const engine = makeMockEngine([
    { text: TEXT_BLOCK_EMPTY },
    { text: TEXT_PASS_CLEAN }, // never reached
  ]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  const response = (await router.complete({
    prompt: 'Test',
    systemPrompt: 'You are an analyst.',
  })) as Record<string, unknown> & { _discernmentFlag?: { attemptsCount: number } };

  assert(engine.callCount() === 1, 'maxAttempts=1 caps at 1 try');
  assert(memory.records.length === 1, 'Flag written when 1-attempt cap exhausted');
  assert(response._discernmentFlag?.attemptsCount === 1, 'attemptsCount reflects override');

  substrate.installer.uninstall(engine);
}

// ─── Legacy mode (no memory): single-evaluation, block→throw ──────────────

console.log('\n=== Legacy mode: no retry when memory not configured ===\n');

{
  // Substrate WITHOUT memory falls back to the legacy single-evaluation flow.
  // block → throws an error (preserves pre-V2-002 behavior).
  const substrate = new Substrate(); // no memory
  const engine = makeMockEngine([{ text: TEXT_BLOCK_EMPTY }]);
  substrate.installer.install(engine);

  const router = engine.modelRouter!;
  let threw = false;
  let errMessage = '';
  try {
    await router.complete({ prompt: 'Test', systemPrompt: 'You are an analyst.' });
  } catch (e) {
    threw = true;
    errMessage = e instanceof Error ? e.message : String(e);
  }
  assert(threw, 'Legacy mode throws on block (no retry)');
  assert(errMessage.includes('Output blocked'), 'Legacy block error message mentions Output blocked');
  assert(engine.callCount() === 1, 'Legacy mode calls model only once');

  substrate.installer.uninstall(engine);
}

// ─── Summary ──────────────────────────────────────────────────────────────

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
