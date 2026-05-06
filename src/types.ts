// runcor-ecosystem types

export interface Law {
  id: number;
  name: string;
  instruction: string;
}

export interface RealitySlice {
  entities: Array<{
    id: string;
    entity_type: string;
    content: string;
    structured: Record<string, unknown>;
    confidence: number;
  }>;
  edges: Array<{
    from_id: string;
    to_id: string;
    type: string;
    weight: number;
    evidence: string;
  }>;
  conflicts: Array<{
    from_id: string;
    to_id: string;
    evidence: string;
  }>;
  last_updated: string;
}

/**
 * Discernment-gate verdict.
 *
 * - `pass`: Output cleared all checks. Return as-is.
 * - `modify`: Substrate proposed a rewrite. Existing consumers may accept the rewrite;
 *             the V2 retry-then-flag installer treats `modify` as a retry signal (NOT a rewrite)
 *             to avoid bypassing Principle V (substrate must not edit agent output).
 * - `block`: Critical law violation. Existing consumers throw. The retry-then-flag installer
 *            treats `block` as a retry signal that consumes one of 3 attempts, escalating to `flag`
 *            on the 3rd consecutive failure.
 * - `escalate`: Substrate signal "stop trying, this needs flagging." The retry-then-flag installer
 *               terminates the retry loop immediately on first occurrence and rolls into `flag`.
 * - `flag` (additive, V2-002): Cycle exhausted the retry loop OR substrate escalated. The substrate
 *          writes a `discernment_flag` MemoryNode and returns the best-of-three response.
 *          Consumers use the existing `Outcome` variants for backwards compat; only the
 *          retry-then-flag installer pathway emits `flag` as the cycle-level verdict.
 */
export type Outcome = 'pass' | 'modify' | 'block' | 'escalate' | 'flag';
export type Severity = 'critical' | 'warning' | 'advisory';

export interface CheckResult {
  law: string;
  passed: boolean;
  outcome: Outcome;
  reason: string;
  modification?: string;
}

export interface DiscernmentResult {
  outcome: Outcome;
  checks: CheckResult[];
  modified?: string;
  reason?: string;
}

export interface DiscernmentConfig {
  mode: 'aggressive' | 'moderate' | 'conservative';
  thresholds: {
    block_on_fail_count: number;
    escalate_on_fail_count: number;
  };
  overrides: Record<string, { severity: Severity }>;
}

export interface EcosystemConfig {
  lawsPath?: string;
  discernmentPath?: string;
  dataCube?: DataCubeReader;
  laws?: Law[];
  discernment?: Partial<DiscernmentConfig>;
  /**
   * Memory recorder used by the retry-then-flag installer (V2-002, FR-019c).
   * When provided, the installer wraps every model call in a 3-attempt retry loop and writes
   * a `discernment_flag` MemoryNode on exhaustion, then returns the best-of-three response.
   * When absent, the installer falls back to the legacy single-evaluation behavior
   * (block→throw, modify→rewrite, escalate→tag) for backwards compatibility with pre-V2 consumers.
   */
  memory?: MemoryRecorder;
  /**
   * Maximum re-ask attempts inside the retry-then-flag loop. Defaults to 3 (FR-019b).
   * Only consulted when `memory` is also provided.
   */
  maxAttempts?: number;
}

/**
 * Minimal interface for writing flag MemoryNodes.
 * Compatible with `runcor-memory.MemorySystem` — the substrate calls `record(content, { tags, R })`
 * on a 3-attempt retry exhaustion. Avoids tight coupling to the full `runcor-memory` surface.
 */
export interface MemoryRecorder {
  record(
    content: string,
    options?: { tags?: string[]; R?: number; source?: string },
  ): Promise<unknown>;
}

/**
 * Per-attempt record produced by the retry-then-flag installer (V2-002).
 * Each attempt captures the model response and the gate's verdict on that response.
 */
export interface AttemptRecord {
  attempt: number;
  outcome: Outcome;
  response: { text: string };
  reason?: string;
  failedLawId?: string;
  tokens?: number;
}

/**
 * Telemetry event payload emitted on the engine's event bus when the retry loop exhausts (FR-019d1).
 */
export interface DiscernmentFlaggedEvent {
  attempts: AttemptRecord[];
  flagNodeId?: string;
  failedLawId?: string;
  returnedResponse: string;
  cycle?: number;
}

// ─────────────────────────────────────────────────────────────────────────
// Prompt-stack pluggable layer types (V2-002, T004 + T005)
//
// `LayerContext` is the per-call context passed to each `PromptLayer.render()`.
// To stay loosely coupled, substrate defines opaque-shape interfaces for foreign types
// (goals from runcor-goals, memory nodes from runcor-memory, tools from runcor's adapter).
// Consumers (V2) provide concrete instances; substrate only reads the surface fields.
// ─────────────────────────────────────────────────────────────────────────

/** Drive pressures snapshot. All values in [0, 1]. */
export interface DrivePressures {
  resource: number;
  curiosity: number;
  reactivity: number;
  coherence: number;
  /** Optional dominant-drive label for prompt rendering. */
  dominant?: { label: 'resource' | 'curiosity' | 'reactivity' | 'coherence'; value: number };
}

/**
 * Minimal goal shape. Compatible with runcor-goals.PlanItem but does not require importing it.
 * V2's GoalsLayer.render reads these fields; other PlanItem fields (status, priority, etc.)
 * are passed through unchanged but unused by substrate.
 */
export interface GoalLike {
  text: string;
  category?: string;
}

/**
 * Minimal memory node shape. Compatible with runcor-memory.MemoryNode for the fields
 * substrate's MemoryRecallLayer needs to render (id, content, M, tags, created_cycle).
 * Other MemoryNode fields (embedding, R, f, t, D, etc.) pass through but aren't read here.
 */
export interface MemoryNodeLike {
  id: string;
  content: string;
  M: number;
  tags?: string[];
  created_cycle?: number;
}

/**
 * Minimal tool definition shape. Compatible with runcor's MCP adapter tool info
 * for the fields substrate's CapabilitiesLayer renders (name + description).
 */
export interface ToolLike {
  name: string;
  description: string;
}

/** Minimal request shape — compatible with runcor's ModelRequest without importing it. */
export interface BaseRequest {
  prompt?: string;
  systemPrompt?: string;
  messages?: Array<{ role: string; content: string }>;
  responseFormat?: 'text' | 'json';
  temperature?: number;
  maxTokens?: number;
  [k: string]: unknown;
}

/**
 * Per-call context passed to `PromptLayer.render()`. Layers read these fields to produce
 * their text contribution; layers do NOT mutate this object.
 *
 * Empty fields (null / empty arrays / null reality) are legitimate at cycle 0 and any cycle
 * where the corresponding cognitive component has produced no output yet (FR-001, FR-076b).
 * Layers that receive empty inputs MUST render `null` rather than fabricating defaults.
 */
export interface LayerContext {
  cycle: number;
  agentRole: 'v2' | 'control';
  /** The original model-call request before substrate wrapping. */
  baseRequest: BaseRequest;
  /** Current drive pressures. Always present (drives are stateless and always defined). */
  drives: DrivePressures;
  /** Top of the goal stack, or null if no goals exist (cycle 0 or pre-first-goal). */
  topGoal: GoalLike | null;
  /** Latest identity self-theory text, or null until first identity reflection completes. */
  identitySelfTheory: string | null;
  /** Précis (≤ ~200 chars) of the last consolidated memory plan, or null when no plan exists. */
  lastPlanPrecis: string | null;
  /** Memory nodes returned by `memory.query(queryText, topK)` for this cycle's MemoryRecall. */
  recalledNodes: MemoryNodeLike[];
  /** Reality slice from runcor-data, or null if cube is empty. */
  realitySlice: RealitySlice | null;
  /** Current adapter view of available tools (FR-092 single source of truth). */
  capabilityList: ToolLike[];
}

/**
 * A composable contributor to the cycle prompt. Owned by `PromptStack`; layers compose
 * deterministically in registration order. Each layer renders text from `LayerContext`
 * or returns `null` to signal "empty layer" (no contribution this cycle).
 */
export interface PromptLayer {
  /**
   * Layer identifier — typically one of the canonical names from
   * specs/002-faithful-rebuild/contracts/prompt-stack-layers.md:
   *   'laws' | 'reality' | 'drives' | 'goals' | 'identity' | 'capabilities' | 'memory_recall'
   * Custom layer names are permitted but consumers should prefer the canonical set for telemetry.
   */
  name: string;
  /**
   * Produce this layer's text contribution. Return `null` (or empty string) when the
   * underlying data is absent — substrate's `PromptStack` filters these out and joins only
   * the non-empty layers with separators.
   */
  render(context: LayerContext): string | null;
}

/** Minimal interface for reading from the data cube (avoids tight coupling) */
export interface DataCubeReader {
  search(query: string, type?: string): Promise<Array<{
    id: string;
    entity_type: string;
    content: string;
    structured: Record<string, unknown>;
    confidence: number;
  }>>;
  getEdges(nodeId: string, type?: string): Array<{
    from_id: string;
    to_id: string;
    type: string;
    weight: number;
    evidence: string;
  }>;
  lastUpdated(): string;
}

export interface ModelComplete {
  complete(request: {
    prompt?: string;
    systemPrompt?: string;
    responseFormat?: 'text' | 'json';
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ text: string }>;
}
