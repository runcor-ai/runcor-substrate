// Ecosystem tests — no API key needed

import { loadLaws, getLawsPrompt, clearLawsCache } from '../src/laws.js';
import { buildRealitySlice, renderRealitySlice } from '../src/reality.js';
import { wrapSystemPrompt } from '../src/prompt-stack.js';
import { evaluateOutput } from '../src/discernment-gate.js';
import { createEcosystem } from '../src/installer.js';
import type { RealitySlice, DataCubeReader } from '../src/types.js';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { passed++; console.log(`  ✓ ${message}`); }
  else { failed++; console.log(`  ✗ ${message}`); }
}

// ── Laws Tests ──

console.log('\n=== Laws Tests ===\n');

clearLawsCache();
const laws = loadLaws();
assert(laws.length === 10, `Loaded ${laws.length} laws (expected 10)`);
assert(laws[0].name === 'reality', 'First law is reality');
assert(laws[9].name === 'uncertainty', 'Last law is uncertainty');

const prompt = getLawsPrompt();
assert(prompt.startsWith('LAWS'), 'Laws prompt starts with LAWS');
assert(prompt.includes('REALITY'), 'Laws prompt includes REALITY');
assert(prompt.includes('UNCERTAINTY'), 'Laws prompt includes UNCERTAINTY');
assert(prompt.length < 2000, `Laws prompt is concise (${prompt.length} chars)`);

// ── Reality Slice Tests ──

console.log('\n=== Reality Slice Tests ===\n');

// Test with no data cube
const emptySlice = await buildRealitySlice('test query', undefined);
assert(emptySlice.entities.length === 0, 'Empty slice with no data cube');

// Test with mock data cube
const mockDataCube: DataCubeReader = {
  async search(query: string) {
    return [
      { id: 'abc-123', entity_type: 'invoice', content: 'Invoice #4821', structured: { amount: 4200, vendor: 'Marketplace Corp' }, confidence: 0.92 },
      { id: 'def-456', entity_type: 'email', content: 'Email about payment', structured: { from: 'sarah@marketplace.com' }, confidence: 0.85 },
    ];
  },
  getEdges(nodeId: string) {
    if (nodeId === 'abc-123') {
      return [{ from_id: 'abc-123', to_id: 'def-456', type: 'references', weight: 0.8, evidence: 'Email mentions invoice' }];
    }
    return [];
  },
  lastUpdated() { return '2025-04-02T14:30:00Z'; },
};

const realitySlice = await buildRealitySlice('marketplace invoices', mockDataCube);
assert(realitySlice.entities.length === 2, 'Reality slice has 2 entities');
assert(realitySlice.edges.length === 1, 'Reality slice has 1 edge');
assert(realitySlice.conflicts.length === 0, 'No conflicts');

const rendered = renderRealitySlice(realitySlice);
assert(rendered.includes('REALITY'), 'Rendered starts with REALITY');
assert(rendered.includes('invoice'), 'Rendered includes entity type');
assert(rendered.includes('references'), 'Rendered includes edge type');

// ── Prompt Stack Tests ──

console.log('\n=== Prompt Stack Tests ===\n');

const wrappedPrompt = wrapSystemPrompt('You are a CEO agent.', prompt, realitySlice);
assert(wrappedPrompt.startsWith('LAWS'), 'Wrapped prompt starts with laws');
assert(wrappedPrompt.includes('REALITY'), 'Wrapped prompt includes reality');
assert(wrappedPrompt.includes('CEO agent'), 'Wrapped prompt includes agent prompt');

// Verify layering order: laws first, then reality, then agent
const lawsIdx = wrappedPrompt.indexOf('LAWS');
const realityIdx = wrappedPrompt.indexOf('REALITY');
const agentIdx = wrappedPrompt.indexOf('CEO agent');
assert(lawsIdx < realityIdx, 'Laws come before reality');
assert(realityIdx < agentIdx, 'Reality comes before agent prompt');

// ── Discernment Gate Tests ──

console.log('\n=== Discernment Gate Tests ===\n');

// Test: clean output passes
const cleanResult = await evaluateOutput({
  input: 'Should we extend credit to Marketplace Corp?',
  output: 'Based on the invoice history (confidence: 0.85), I recommend denying the credit extension because they have 2 late payments. Success criteria: no new overdue invoices within 30 days.',
  realitySlice,
});
assert(cleanResult.outcome === 'pass', `Clean output passes (got: ${cleanResult.outcome})`);

// Test: empty output is blocked (constraint violation = critical)
const emptyResult = await evaluateOutput({
  input: 'What should we do?',
  output: '',
  realitySlice,
});
assert(emptyResult.outcome === 'block', `Empty output is blocked (got: ${emptyResult.outcome})`);

// Test: output with unknown entity IDs is blocked
const badIdResult = await evaluateOutput({
  input: 'Check invoices',
  output: 'Entity 12345678-1234-1234-1234-123456789abc has outstanding balance.',
  realitySlice,
});
assert(badIdResult.outcome === 'block', `Unknown entity ID blocked (got: ${badIdResult.outcome})`);

// Test: all 10 checks run
const fullResult = await evaluateOutput({
  input: 'test',
  output: 'This is a test response with some content.',
  realitySlice,
});
assert(fullResult.checks.length === 10, `All 10 checks run (got: ${fullResult.checks.length})`);

// Test: check names match laws
const checkLaws = fullResult.checks.map(c => c.law).sort();
const expectedLaws = ['compounding', 'constraint', 'cost_value', 'feedback', 'judgment', 'memory', 'reality', 'simplicity', 'translation', 'uncertainty'].sort();
assert(JSON.stringify(checkLaws) === JSON.stringify(expectedLaws), 'All 10 law checks present');

// ── createEcosystem Tests ──

console.log('\n=== createEcosystem Tests ===\n');

const eco = createEcosystem({ dataCube: mockDataCube });
assert(eco.getLawsPrompt().includes('LAWS'), 'Ecosystem returns laws prompt');

const ecoReality = await eco.getReality('invoices');
assert(ecoReality.entities.length === 2, 'Ecosystem builds reality slice');

const ecoEval = await eco.evaluate('test', 'Response with evidence and reasoning.', ecoReality);
assert(ecoEval.outcome === 'pass' || ecoEval.outcome === 'escalate', `Ecosystem evaluates output (got: ${ecoEval.outcome})`);

// ── Summary ──

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
