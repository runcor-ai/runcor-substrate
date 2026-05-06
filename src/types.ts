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
