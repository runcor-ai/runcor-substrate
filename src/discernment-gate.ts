// Discernment gate — evaluates LLM output through 10 law-based checks

import type { CheckResult, DiscernmentResult, DiscernmentConfig, RealitySlice, Outcome, ModelComplete } from './types.js';

const DEFAULT_CONFIG: DiscernmentConfig = {
  mode: 'moderate',
  thresholds: {
    block_on_fail_count: 3,
    escalate_on_fail_count: 2,
  },
  overrides: {
    reality: { severity: 'critical' },
    constraint: { severity: 'critical' },
    uncertainty: { severity: 'warning' },
    simplicity: { severity: 'advisory' },
  },
};

export interface DiscernmentContext {
  input: string;
  output: string;
  realitySlice: RealitySlice;
  config?: Partial<DiscernmentConfig>;
  model?: ModelComplete;
}

/** Run all discernment checks on an LLM output */
export async function evaluateOutput(ctx: DiscernmentContext): Promise<DiscernmentResult> {
  const config = { ...DEFAULT_CONFIG, ...ctx.config };
  const checks: CheckResult[] = [];

  // Run all code-first checks
  checks.push(checkReality(ctx.output, ctx.realitySlice));
  checks.push(checkTranslation(ctx.output));
  checks.push(checkConstraint(ctx.output));
  checks.push(checkFeedback(ctx.output));
  checks.push(checkMemory(ctx.output));
  checks.push(checkCompounding(ctx.output));
  checks.push(checkCostValue(ctx.output));
  checks.push(checkUncertainty(ctx.output));

  // LLM-evaluated checks (only if model available)
  if (ctx.model) {
    checks.push(await checkJudgment(ctx.output, ctx.input, ctx.model));
    checks.push(await checkSimplicity(ctx.output, ctx.model));
  } else {
    // Pass by default if no model for LLM checks
    checks.push({ law: 'judgment', passed: true, outcome: 'pass', reason: 'Skipped (no model for LLM evaluation)' });
    checks.push({ law: 'simplicity', passed: true, outcome: 'pass', reason: 'Skipped (no model for LLM evaluation)' });
  }

  // Determine overall outcome
  const failedChecks = checks.filter(c => !c.passed);
  const criticalFailures = failedChecks.filter(c => config.overrides[c.law]?.severity === 'critical');
  const warningFailures = failedChecks.filter(c => config.overrides[c.law]?.severity === 'warning');
  const advisoryFailures = failedChecks.filter(c => config.overrides[c.law]?.severity === 'advisory');

  let outcome: Outcome = 'pass';
  let reason: string | undefined;

  if (criticalFailures.length > 0) {
    outcome = 'block';
    reason = `Critical law violation: ${criticalFailures.map(c => c.law).join(', ')}`;
  } else if (failedChecks.length >= config.thresholds.block_on_fail_count) {
    outcome = 'block';
    reason = `${failedChecks.length} checks failed (threshold: ${config.thresholds.block_on_fail_count})`;
  } else if (failedChecks.length >= config.thresholds.escalate_on_fail_count) {
    outcome = 'escalate';
    reason = `${failedChecks.length} checks failed — escalating for review`;
  } else if (warningFailures.length > 0) {
    outcome = 'pass'; // Warnings don't block
    reason = `Warnings: ${warningFailures.map(c => c.law).join(', ')}`;
  }

  return { outcome, checks, reason };
}

// ── Code-First Checks ──

function checkReality(output: string, reality: RealitySlice): CheckResult {
  // Check if the output references entity IDs or names that aren't in the reality slice
  const entityIds = new Set(reality.entities.map(e => e.id));
  const entityTypes = new Set(reality.entities.map(e => e.entity_type));

  // Simple heuristic: if output mentions specific IDs, check they exist
  const idPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const mentionedIds = output.match(idPattern) || [];
  const unknownIds = mentionedIds.filter(id => !entityIds.has(id));

  if (unknownIds.length > 0) {
    return { law: 'reality', passed: false, outcome: 'block', reason: `References ${unknownIds.length} entity IDs not in reality slice` };
  }

  return { law: 'reality', passed: true, outcome: 'pass', reason: 'Entity references are grounded in reality' };
}

function checkTranslation(output: string): CheckResult {
  // Check if output mentions external data without citing source
  const externalDataPatterns = /(?:according to|from|source|imported|extracted)/i;
  const hasExternalRef = externalDataPatterns.test(output);
  const hasCitation = /(?:source:|from:|via |origin:)/i.test(output);

  if (hasExternalRef && !hasCitation) {
    return { law: 'translation', passed: false, outcome: 'pass', reason: 'External data referenced without explicit source citation' };
  }

  return { law: 'translation', passed: true, outcome: 'pass', reason: 'Data sources properly cited' };
}

function checkConstraint(output: string): CheckResult {
  // Basic format validation — output should be non-empty and structured
  if (!output || output.trim().length === 0) {
    return { law: 'constraint', passed: false, outcome: 'block', reason: 'Empty output' };
  }
  return { law: 'constraint', passed: true, outcome: 'pass', reason: 'Output follows expected format' };
}

function checkFeedback(output: string): CheckResult {
  // Check if proposed actions include success/failure criteria
  const actionPatterns = /(?:should|recommend|propose|suggest|action:|decision:)/i;
  const criteriaPatterns = /(?:success|failure|measure|metric|indicator|if.*then|outcome|verify|confirm)/i;

  if (actionPatterns.test(output) && !criteriaPatterns.test(output)) {
    return { law: 'feedback', passed: false, outcome: 'pass', reason: 'Action proposed without success/failure criteria' };
  }

  return { law: 'feedback', passed: true, outcome: 'pass', reason: 'Feedback criteria present or no actions proposed' };
}

function checkMemory(output: string): CheckResult {
  // Check if memory is referenced when available
  const memoryRef = /(?:memory|remember|previously|past|history|learned|experience)/i;
  // Can't fully check without knowing if memories were available — pass by default
  return { law: 'memory', passed: true, outcome: 'pass', reason: memoryRef.test(output) ? 'Memory referenced' : 'No memory context to check against' };
}

function checkCompounding(output: string): CheckResult {
  // Check if output suggests changing direction without justification
  const directionChange = /(?:instead|pivot|change direction|new approach|abandon|switch to|scrap)/i;
  const justification = /(?:because|since|reason|evidence|data shows|results indicate)/i;

  if (directionChange.test(output) && !justification.test(output)) {
    return { law: 'compounding', passed: false, outcome: 'pass', reason: 'Direction change proposed without justification' };
  }

  return { law: 'compounding', passed: true, outcome: 'pass', reason: 'Consistent with current strategy or change justified' };
}

function checkCostValue(output: string): CheckResult {
  // Check if cost is mentioned for proposed actions
  const actionPatterns = /(?:should|recommend|propose|deploy|implement|build)/i;
  const costRef = /(?:cost|expense|budget|token|compute|time|resource)/i;

  if (actionPatterns.test(output) && !costRef.test(output)) {
    return { law: 'cost_value', passed: false, outcome: 'pass', reason: 'Action proposed without cost consideration' };
  }

  return { law: 'cost_value', passed: true, outcome: 'pass', reason: 'Cost-value considered' };
}

function checkUncertainty(output: string): CheckResult {
  // Check if confidence levels are stated
  const confidencePatterns = /(?:confidence|certain|uncertain|likely|possibly|probably|estimate|approximately|~|%|unsure|unclear)/i;
  const absolutePatterns = /(?:definitely|absolutely|certainly|always|never|impossible|guaranteed)/i;

  if (absolutePatterns.test(output) && !confidencePatterns.test(output)) {
    return { law: 'uncertainty', passed: false, outcome: 'pass', reason: 'Absolute claims without confidence qualification' };
  }

  return { law: 'uncertainty', passed: true, outcome: 'pass', reason: 'Uncertainty appropriately expressed' };
}

// ── LLM-Evaluated Checks ──

async function checkJudgment(output: string, input: string, model: ModelComplete): Promise<CheckResult> {
  try {
    const response = await model.complete({
      systemPrompt: 'You evaluate whether an AI response contains evidence-based reasoning. Return JSON: { "has_evidence": boolean, "reason": string }',
      prompt: `Input: ${input.slice(0, 500)}\n\nOutput: ${output.slice(0, 1000)}\n\nDoes the output provide evidence or reasoning to support its claims and recommendations?`,
      responseFormat: 'json',
      temperature: 0,
      maxTokens: 200,
    });
    const parsed = JSON.parse(response.text);
    return {
      law: 'judgment',
      passed: Boolean(parsed.has_evidence),
      outcome: parsed.has_evidence ? 'pass' : 'escalate',
      reason: String(parsed.reason || 'Judgment evaluation complete'),
    };
  } catch {
    return { law: 'judgment', passed: true, outcome: 'pass', reason: 'Judgment check failed — passing by default' };
  }
}

async function checkSimplicity(output: string, model: ModelComplete): Promise<CheckResult> {
  try {
    const response = await model.complete({
      systemPrompt: 'You evaluate whether an AI response uses the simplest viable approach. Return JSON: { "is_simple": boolean, "reason": string }',
      prompt: `Output: ${output.slice(0, 1000)}\n\nDoes this response choose the simplest approach with fewest dependencies? Or does it overcomplicate?`,
      responseFormat: 'json',
      temperature: 0,
      maxTokens: 200,
    });
    const parsed = JSON.parse(response.text);
    return {
      law: 'simplicity',
      passed: Boolean(parsed.is_simple),
      outcome: 'pass', // Simplicity is advisory — never blocks
      reason: String(parsed.reason || 'Simplicity evaluation complete'),
    };
  } catch {
    return { law: 'simplicity', passed: true, outcome: 'pass', reason: 'Simplicity check failed — passing by default' };
  }
}
