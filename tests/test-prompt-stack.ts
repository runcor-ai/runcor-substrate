// Tests for the V2-002 PromptStack class — layer order, separator joining, empty-layer
// contracts, and the FR-076b cycle-0 contract (no fabricated content when cognitive layers
// have no inputs yet).
//
// Per autonomous-company-v2/specs/002-faithful-rebuild/tasks.md T008.

import {
  PromptStack,
  LawsLayer,
  RealityLayer,
  LAYER_SEPARATOR,
} from '../src/prompt-stack.js';
import type { PromptLayer, LayerContext, RealitySlice } from '../src/types.js';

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

function makeLayerContext(overrides: Partial<LayerContext> = {}): LayerContext {
  return {
    cycle: 0,
    agentRole: 'v2',
    baseRequest: { prompt: 'Test request' },
    drives: { resource: 0, curiosity: 0, reactivity: 0, coherence: 0 },
    topGoal: null,
    identitySelfTheory: null,
    lastPlanPrecis: null,
    recalledNodes: [],
    realitySlice: null,
    capabilityList: [],
    ...overrides,
  };
}

function makeRealitySlice(entityCount: number): RealitySlice {
  return {
    entities: Array.from({ length: entityCount }, (_, i) => ({
      id: `entity-${i}`,
      entity_type: 'document',
      content: `Entity ${i}`,
      structured: { name: `Item ${i}` },
      confidence: 0.9,
    })),
    edges: [],
    conflicts: [],
    last_updated: '2026-05-05T00:00:00Z',
  };
}

class CapturingLayer implements PromptLayer {
  readonly name: string;
  invocations = 0;
  lastContext: LayerContext | null = null;

  constructor(name: string, private readonly text: string | null) {
    this.name = name;
  }

  render(context: LayerContext): string | null {
    this.invocations++;
    this.lastContext = context;
    return this.text;
  }
}

// ─── Default layers: LawsLayer always non-empty ─────────────────────────

console.log('\n=== LawsLayer ===\n');

{
  const layer = new LawsLayer('LAWS — These rules govern all reasoning.');
  const rendered = layer.render(makeLayerContext());

  assert(layer.name === 'laws', 'LawsLayer.name === "laws"');
  assert(rendered !== null && rendered.startsWith('LAWS'), 'LawsLayer renders the laws prompt');
  // Empty context shouldn't make laws empty — laws are always required (Principle V).
  const renderedEmpty = layer.render(makeLayerContext({ realitySlice: null, drives: { resource: 0, curiosity: 0, reactivity: 0, coherence: 0 } }));
  assert(renderedEmpty !== null && renderedEmpty.length > 0, 'LawsLayer never renders null (always non-empty)');
}

// ─── RealityLayer: null when realitySlice is empty or missing ──────────

console.log('\n=== RealityLayer (empty contract) ===\n');

{
  const layer = new RealityLayer();

  assert(layer.name === 'reality', 'RealityLayer.name === "reality"');

  // Cycle-0 contract: realitySlice = null → render null
  const noSlice = layer.render(makeLayerContext({ realitySlice: null }));
  assert(noSlice === null, 'RealityLayer renders null when realitySlice is null (cycle 0)');

  // Empty entities → render null (no point rendering an empty REALITY block)
  const emptySlice = layer.render(makeLayerContext({ realitySlice: makeRealitySlice(0) }));
  assert(emptySlice === null, 'RealityLayer renders null when realitySlice has 0 entities');

  // Non-empty entities → render text
  const populated = layer.render(makeLayerContext({ realitySlice: makeRealitySlice(2) }));
  assert(populated !== null && populated.includes('REALITY'), 'RealityLayer renders text when entities are present');
  assert(populated !== null && populated.includes('document'), 'RealityLayer rendered text mentions entity_type');
}

// ─── PromptStack: assemble in registration order, skip empty layers ────

console.log('\n=== PromptStack assembly ===\n');

{
  const a = new CapturingLayer('a', 'Block A');
  const b = new CapturingLayer('b', 'Block B');
  const c = new CapturingLayer('c', 'Block C');
  const stack = new PromptStack([a, b, c]);

  const result = stack.assemble(makeLayerContext());
  const expected = `Block A${LAYER_SEPARATOR}Block B${LAYER_SEPARATOR}Block C`;

  assert(result === expected, 'Layers concatenated in registration order with separator');
  assert(a.invocations === 1, 'Layer a invoked exactly once per assemble');
  assert(b.invocations === 1, 'Layer b invoked exactly once per assemble');
  assert(c.invocations === 1, 'Layer c invoked exactly once per assemble');
}

{
  // Empty layers skipped from output, but layerNames() still reports all registered names.
  const a = new CapturingLayer('a', 'Block A');
  const empty = new CapturingLayer('empty', null);
  const c = new CapturingLayer('c', 'Block C');
  const stack = new PromptStack([a, empty, c]);

  const result = stack.assemble(makeLayerContext());
  assert(
    result === `Block A${LAYER_SEPARATOR}Block C`,
    'Null-rendering layer is dropped from assembled output',
  );
  assert(!result.includes('null'), 'Null is not stringified into output');
  assert(
    JSON.stringify(stack.layerNames()) === JSON.stringify(['a', 'empty', 'c']),
    'layerNames() returns ALL registered names regardless of empty contracts',
  );
}

{
  // Empty-string return is also treated as "skip"
  const stack = new PromptStack([
    new CapturingLayer('a', 'Block A'),
    new CapturingLayer('b', ''),
    new CapturingLayer('c', '   '), // whitespace-only also empty
    new CapturingLayer('d', 'Block D'),
  ]);
  const result = stack.assemble(makeLayerContext());
  assert(
    result === `Block A${LAYER_SEPARATOR}Block D`,
    'Empty-string and whitespace-only renders are skipped',
  );
}

// ─── PromptStack: nonEmptyLayerNames ──────────────────────────────────

console.log('\n=== PromptStack.nonEmptyLayerNames ===\n');

{
  const stack = new PromptStack([
    new CapturingLayer('alpha', 'A'),
    new CapturingLayer('beta', null),
    new CapturingLayer('gamma', 'G'),
  ]);
  const names = stack.nonEmptyLayerNames(makeLayerContext());
  assert(JSON.stringify(names) === JSON.stringify(['alpha', 'gamma']), 'nonEmptyLayerNames omits empty');
}

// ─── PromptStack: defensive copy of input layers array ─────────────────

console.log('\n=== PromptStack defensive copy ===\n');

{
  const layers: PromptLayer[] = [
    new CapturingLayer('first', 'First'),
    new CapturingLayer('second', 'Second'),
  ];
  const stack = new PromptStack(layers);

  // Mutating the original array AFTER construction should not affect the stack.
  layers.push(new CapturingLayer('intruder', 'Intruder'));
  const result = stack.assemble(makeLayerContext());

  assert(!result.includes('Intruder'), 'Mutating input array post-construction does not affect stack');
  assert(stack.layerNames().length === 2, 'layerNames() reflects only the layers passed at construction');
}

// ─── FR-076b: cycle-0 contract (V2 canonical layer set) ─────────────────

console.log('\n=== FR-076b cycle-0 canonical layer behavior ===\n');

{
  // Simulate V2's canonical 7-layer registration. Substrate provides defaults for
  // laws + reality; cognitive layers (drives/goals/identity/capabilities/memory_recall)
  // are V2-side stubs here (we only care about empty-contract behavior at cycle 0).
  class StubLayer implements PromptLayer {
    constructor(public readonly name: string, private readonly emit: boolean) {}
    render(): string | null {
      return this.emit ? `(${this.name} content)` : null;
    }
  }

  const stack = new PromptStack([
    new LawsLayer('LAWS — non-empty.'),
    new RealityLayer(),
    new StubLayer('drives', true), // drives are always defined (always non-empty)
    new StubLayer('goals', false), // empty at cycle 0 (no goals proposed yet)
    new StubLayer('identity', false), // empty at cycle 0 (no reflection yet)
    new StubLayer('capabilities', true), // always non-empty (≥7 inherited tools)
    new StubLayer('memory_recall', false), // empty at cycle 0 (no goals AND no plan)
  ]);

  const cycle0Context = makeLayerContext({ cycle: 0, realitySlice: null });
  const nonEmpty = stack.nonEmptyLayerNames(cycle0Context);

  assert(
    nonEmpty.includes('laws') && nonEmpty.includes('drives') && nonEmpty.includes('capabilities'),
    'Cycle 0: laws + drives + capabilities are non-empty (FR-076b)',
  );
  assert(
    !nonEmpty.includes('reality') &&
      !nonEmpty.includes('goals') &&
      !nonEmpty.includes('identity') &&
      !nonEmpty.includes('memory_recall'),
    'Cycle 0: reality + goals + identity + memory_recall are empty (FR-076b)',
  );
  assert(nonEmpty.length === 3, 'Cycle 0: exactly 3 non-empty layers');

  const assembled = stack.assemble(cycle0Context);
  assert(assembled.includes('LAWS'), 'Cycle 0 prompt contains LAWS');
  assert(assembled.includes('drives content'), 'Cycle 0 prompt contains drives');
  assert(assembled.includes('capabilities content'), 'Cycle 0 prompt contains capabilities');
  assert(!assembled.includes('goals content'), 'Cycle 0 prompt does NOT contain goals');
  assert(!assembled.includes('identity content'), 'Cycle 0 prompt does NOT contain identity');
  assert(!assembled.includes('memory_recall content'), 'Cycle 0 prompt does NOT contain memory_recall');
}

// ─── Determinism: same context → byte-identical output ─────────────────

console.log('\n=== PromptStack determinism ===\n');

{
  const stack = new PromptStack([
    new LawsLayer('LAWS — fixed.'),
    new RealityLayer(),
  ]);
  const ctx = makeLayerContext({ realitySlice: makeRealitySlice(2) });

  const a = stack.assemble(ctx);
  const b = stack.assemble(ctx);

  assert(a === b, 'Same LayerContext produces byte-identical output across two assemble() calls');
}

// ─── Summary ──────────────────────────────────────────────────────────

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
