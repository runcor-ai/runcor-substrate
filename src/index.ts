// runcor-ecosystem — public API

export { createEcosystem } from './installer.js';
export type { Ecosystem } from './installer.js';
// V2-002 class-based API (T006):
export { Substrate, SubstrateInstaller, createSubstrate, createSubstrateFromEcosystemConfig } from './substrate.js';
export type { SubstrateOptions, InstallableEngine } from './substrate.js';
export { loadLaws, getLawsPrompt, clearLawsCache } from './laws.js';
export { buildRealitySlice, renderRealitySlice } from './reality.js';
export { wrapSystemPrompt, wrapPrompt } from './prompt-stack.js';
// Pluggable prompt-layer registry (V2-002, T004):
export { PromptStack, LawsLayer, RealityLayer, LAYER_SEPARATOR } from './prompt-stack.js';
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
  // Pluggable prompt layers (V2-002, T004 + T005):
  PromptLayer,
  LayerContext,
  DrivePressures,
  GoalLike,
  MemoryNodeLike,
  ToolLike,
  BaseRequest,
} from './types.js';
