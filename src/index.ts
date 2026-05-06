// runcor-ecosystem — public API

export { createEcosystem } from './installer.js';
export type { Ecosystem } from './installer.js';
export { loadLaws, getLawsPrompt, clearLawsCache } from './laws.js';
export { buildRealitySlice, renderRealitySlice } from './reality.js';
export { wrapSystemPrompt, wrapPrompt } from './prompt-stack.js';
export { evaluateOutput } from './discernment-gate.js';

// Types
export type {
  Law,
  RealitySlice,
  Outcome,
  Severity,
  CheckResult,
  DiscernmentResult,
  DiscernmentConfig,
  EcosystemConfig,
  DataCubeReader,
  ModelComplete,
  // Retry-then-flag (V2-002, FR-019b–FR-019g):
  MemoryRecorder,
  AttemptRecord,
  DiscernmentFlaggedEvent,
} from './types.js';
