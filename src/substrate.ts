// Class-based Substrate / SubstrateInstaller wrappers (V2-002, T006).
//
// Provides the API surface specified in
// autonomous-company-v2/specs/002-faithful-rebuild/research.md §R3:
//
//   class Substrate {
//     constructor(opts: { laws, dataCubeReader, layers, memory?, ... });
//     installer: SubstrateInstaller;
//     promptStack: PromptStack;
//     discernmentGate: DiscernmentGate;  // exposed via evaluate() method
//   }
//
//   class SubstrateInstaller {
//     install(engine): void;          // monkey-patches engine.modelRouter.complete; throws if already installed
//     isInstalled(engine): boolean;   // for V2's boot-time engagement check (FR-012)
//     uninstall(engine): void;        // for tests; restores original complete()
//   }
//
// The class-based installer uses the pluggable PromptStack registry (T004) to assemble
// each call's prompt from the registered layers. When V2's flow handler attaches
// `request.__substrateLayerContext`, the installer feeds that context to PromptStack.assemble().
// Otherwise it falls back to a minimal LayerContext built from the request alone (laws + reality
// only; cognitive layers render empty), preserving usability for callers that don't yet thread
// LayerContext through their request.

import type {
  EcosystemConfig,
  DiscernmentResult,
  DiscernmentConfig,
  DataCubeReader,
  LayerContext,
  PromptLayer,
  Law,
  RealitySlice,
  MemoryRecorder,
  BaseRequest,
} from './types.js';
import { PromptStack, LawsLayer, RealityLayer } from './prompt-stack.js';
import { getLawsPrompt, loadLaws } from './laws.js';
import { buildRealitySlice } from './reality.js';
import { evaluateOutput } from './discernment-gate.js';
import { runRetryThenFlagLoop } from './retry-then-flag.js';

/**
 * Symbol-branded marker on patched `complete` methods. Used by `SubstrateInstaller.isInstalled`
 * to detect engagement without keeping a global registry. Each installed instance writes the
 * same symbol; an instance can verify *its own* installation via the WeakMap `originals`.
 */
const INSTALLED_MARKER: unique symbol = Symbol.for('runcor-substrate/installed');

/**
 * Minimal engine surface the installer needs. Compatible with `runcor`'s `Runcor` class
 * (which exposes `modelRouter` and `emit` from EventEmitter) and with the legacy minimal
 * interface used by the existing `createEcosystem` installer.
 */
export interface InstallableEngine {
  modelRouter?: {
    complete: (...args: unknown[]) => Promise<unknown>;
    [k: string]: unknown;
  };
  emit?: (event: string, ...args: unknown[]) => void;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
}

export interface SubstrateOptions {
  /**
   * Laws governing all discernment. If omitted, falls back to the cached default laws
   * (loaded from config/ecosystem.yaml or DEFAULT_LAWS hardcoded in laws.ts).
   */
  laws?: Law[];
  /** Path to a YAML laws file. Mutually exclusive with `laws`. */
  lawsPath?: string;
  /** Data-cube reader used by the RealityLayer + buildRealitySlice fallback. */
  dataCubeReader?: DataCubeReader;
  /**
   * Ordered layer registry. If omitted, defaults to `[LawsLayer, RealityLayer]` —
   * V2 passes the full canonical 7-layer set per `contracts/prompt-stack-layers.md`.
   */
  layers?: PromptLayer[];
  /**
   * MemoryRecorder for the retry-then-flag exhaustion path (FR-019c). When provided, the
   * installer engages the 3-attempt loop and writes `discernment_flag` MemoryNodes on exhaustion.
   * When absent, falls back to the legacy single-evaluation behavior.
   */
  memory?: MemoryRecorder;
  /** Maximum retry attempts. Defaults to 3 (FR-019b). */
  maxAttempts?: number;
  /** Discernment-gate config overrides. */
  discernment?: Partial<DiscernmentConfig>;
}

/**
 * V2-002 SubstrateInstaller: monkey-patches an engine's `modelRouter.complete` and tracks
 * installation state for `isInstalled` / `uninstall` lifecycle.
 */
export class SubstrateInstaller {
  /** Original `complete` per patched engine, used for `uninstall`. */
  private readonly originals = new WeakMap<object, (...args: unknown[]) => Promise<unknown>>();

  constructor(
    private readonly opts: {
      lawsPrompt: string;
      laws: Law[];
      dataCubeReader?: DataCubeReader;
      promptStack: PromptStack;
      memory?: MemoryRecorder;
      maxAttempts: number;
      discernment?: Partial<DiscernmentConfig>;
    },
  ) {}

  /**
   * Wrap the engine's `modelRouter.complete` with the substrate gate (PromptStack assembly +
   * discernment gate; retry-then-flag when memory is configured).
   *
   * Throws if this engine's `modelRouter.complete` already carries an `INSTALLED_MARKER` brand —
   * idempotent install is a usage error (suggests double-install or stale engine).
   */
  install(engine: InstallableEngine): void {
    const router = engine.modelRouter;
    if (!router) {
      throw new Error(
        '[substrate] Cannot install — engine.modelRouter is undefined. The engine must expose a modelRouter with a `complete` method.',
      );
    }

    if (this.isInstalled(engine)) {
      throw new Error(
        '[substrate] Already installed on this engine. Call uninstall() first or use a fresh engine instance.',
      );
    }

    const originalComplete = router.complete.bind(router);
    this.originals.set(router, originalComplete);

    const wrapped = async (...args: unknown[]): Promise<unknown> => {
      const request = args[0] as Record<string, unknown>;

      // Build LayerContext: prefer one attached to the request by the consumer (V2's flow handler);
      // otherwise build a minimal context from the request alone for backwards compat.
      const attached = (request as Record<string, unknown>).__substrateLayerContext as
        | LayerContext
        | undefined;
      const layerContext = attached ?? (await this.buildFallbackLayerContext(request));

      // Strip the marker before forwarding so it doesn't leak into provider calls.
      if (attached) {
        delete (request as Record<string, unknown>).__substrateLayerContext;
      }

      // Assemble the layered system prompt via the registered PromptStack.
      const layeredSystemPrompt = this.opts.promptStack.assemble(layerContext);

      // Inject into request: the layered block becomes (or prepends to) the systemPrompt.
      const existingSystem = typeof request.systemPrompt === 'string' ? String(request.systemPrompt) : '';
      request.systemPrompt = existingSystem
        ? `${layeredSystemPrompt}\n\n${existingSystem}`
        : layeredSystemPrompt;

      const realitySlice = layerContext.realitySlice ?? this.emptyRealitySlice();
      const callContext = String(request.prompt || request.systemPrompt || '');

      // Retry-then-flag mode (V2-002) when memory is configured.
      if (this.opts.memory) {
        return runRetryThenFlagLoop({
          request,
          originalComplete,
          context: callContext,
          realitySlice,
          maxAttempts: this.opts.maxAttempts,
          memory: this.opts.memory,
          engine,
          discernmentConfig: this.opts.discernment,
        });
      }

      // Legacy single-evaluation mode — same outcome handling as the createEcosystem installer.
      const response = (await originalComplete(request)) as { text: string };

      const discernment = await evaluateOutput({
        input: callContext,
        output: response.text,
        realitySlice,
        config: this.opts.discernment,
      });

      if (engine.emit) {
        engine.emit('ecosystem:discernment', {
          outcome: discernment.outcome,
          checks: discernment.checks,
          timestamp: new Date(),
        });
      }

      if (discernment.outcome === 'block') {
        if (engine.emit) engine.emit('ecosystem:blocked', { reason: discernment.reason });
        throw new Error(`[ecosystem] Output blocked: ${discernment.reason}`);
      }

      if (discernment.outcome === 'modify' && discernment.modified) {
        return { ...response, text: discernment.modified };
      }

      if (discernment.outcome === 'escalate') {
        if (engine.emit) engine.emit('ecosystem:escalated', { reason: discernment.reason });
        return { ...response, _escalated: true, _escalateReason: discernment.reason };
      }

      return response;
    };

    // Brand the wrapped method so isInstalled() can detect engagement.
    Object.defineProperty(wrapped, INSTALLED_MARKER, { value: true, enumerable: false, configurable: false });
    router.complete = wrapped;
  }

  /**
   * Returns true if this installer's `install` has been called on the given engine and
   * the patched method is still in place (i.e., no third party has replaced `complete`).
   *
   * Implementation: checks both (a) the WeakMap has an original-fn entry for this router, AND
   * (b) the current `complete` has our `INSTALLED_MARKER` brand. The brand alone is insufficient
   * because a different `SubstrateInstaller` instance could have installed; the WeakMap entry
   * confirms it was *this* installer.
   */
  isInstalled(engine: InstallableEngine): boolean {
    const router = engine.modelRouter;
    if (!router) return false;
    if (!this.originals.has(router)) return false;
    const branded = (router.complete as unknown as { [k: symbol]: unknown })[INSTALLED_MARKER];
    return branded === true;
  }

  /**
   * Restore the engine's original `complete` method. No-op if not installed (per FR-012 we
   * fail closed on install failures, but uninstall must be idempotent for tests + cleanup paths).
   */
  uninstall(engine: InstallableEngine): void {
    const router = engine.modelRouter;
    if (!router) return;
    const original = this.originals.get(router);
    if (!original) return;
    router.complete = original;
    this.originals.delete(router);
  }

  /**
   * Build a minimal LayerContext from the request alone — used when the consumer hasn't
   * attached `__substrateLayerContext`. Cognitive-layer fields are zero/empty so cognitive
   * layers render `null` (empty); only `laws` (and `reality`, if the cube has matches) emit text.
   */
  private async buildFallbackLayerContext(request: Record<string, unknown>): Promise<LayerContext> {
    const callText = String(request.prompt || request.systemPrompt || '');
    const realitySlice = await buildRealitySlice(callText, this.opts.dataCubeReader);
    return {
      cycle: -1,
      agentRole: 'v2',
      baseRequest: request as BaseRequest,
      drives: { resource: 0, curiosity: 0, reactivity: 0, coherence: 0 },
      topGoal: null,
      identitySelfTheory: null,
      lastPlanPrecis: null,
      recalledNodes: [],
      realitySlice,
      capabilityList: [],
    };
  }

  private emptyRealitySlice(): RealitySlice {
    return { entities: [], edges: [], conflicts: [], last_updated: new Date().toISOString() };
  }
}

/**
 * Class-based Substrate facade per V2-002 research.md §R3.
 * Holds the installer + prompt stack + discernment-gate config; consumers access them as members.
 */
export class Substrate {
  readonly installer: SubstrateInstaller;
  readonly promptStack: PromptStack;
  readonly laws: Law[];
  readonly lawsPrompt: string;
  private readonly discernmentConfig?: Partial<DiscernmentConfig>;
  private readonly dataCubeReader?: DataCubeReader;

  constructor(opts: SubstrateOptions = {}) {
    this.laws = opts.laws ?? loadLaws(opts.lawsPath);
    this.lawsPrompt = getLawsPrompt(opts.lawsPath);
    this.dataCubeReader = opts.dataCubeReader;
    this.discernmentConfig = opts.discernment;

    // Default layer set: laws + reality only. V2 passes the full canonical 7-layer set.
    const layers: PromptLayer[] = opts.layers ?? [new LawsLayer(this.lawsPrompt), new RealityLayer()];
    this.promptStack = new PromptStack(layers);

    this.installer = new SubstrateInstaller({
      lawsPrompt: this.lawsPrompt,
      laws: this.laws,
      dataCubeReader: this.dataCubeReader,
      promptStack: this.promptStack,
      memory: opts.memory,
      maxAttempts: Math.max(1, opts.maxAttempts ?? 3),
      discernment: this.discernmentConfig,
    });
  }

  /**
   * Run the discernment gate against an input/output pair. Useful for direct evaluation
   * outside the patched-router flow (e.g., by V2's tests or out-of-band auditors).
   */
  async evaluate(
    input: string,
    output: string,
    realitySlice: RealitySlice,
  ): Promise<DiscernmentResult> {
    return evaluateOutput({ input, output, realitySlice, config: this.discernmentConfig });
  }

  /** Build a reality slice for a given context — proxy to the data-cube-backed builder. */
  async getReality(context: string): Promise<RealitySlice> {
    return buildRealitySlice(context, this.dataCubeReader);
  }
}

/**
 * Convenience factory matching the `createEcosystem` shape but returning a class-based `Substrate`.
 * Most consumers should call `new Substrate(opts)` directly.
 */
export function createSubstrate(opts: SubstrateOptions = {}): Substrate {
  return new Substrate(opts);
}

// Tag the legacy EcosystemConfig as also acceptable input for createSubstrate
// (in case a consumer is migrating from createEcosystem and hasn't refactored yet).
export function createSubstrateFromEcosystemConfig(config: EcosystemConfig): Substrate {
  return new Substrate({
    laws: config.laws,
    lawsPath: config.lawsPath,
    dataCubeReader: config.dataCube,
    memory: config.memory,
    maxAttempts: config.maxAttempts,
    discernment: config.discernment,
  });
}
