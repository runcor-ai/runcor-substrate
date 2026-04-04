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

export type Outcome = 'pass' | 'modify' | 'block' | 'escalate';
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
