# runcor-substrate

The substrate layer for the [runcor](https://github.com/runcor-ai/runcor) AI runtime. Laws, reality, and discernment — the invisible layer underneath that agents can't see and can't bypass.

> **v0.2.0 — V2-002 retry-then-flag.** Adds a 3-attempt feedback-driven re-ask loop with retry-then-flag exhaustion (writes a `discernment_flag` MemoryNode, returns the best-of-three response, lets the cycle proceed). Adds the additive `'flag'` Outcome variant. Adds a class-based `Substrate` / `SubstrateInstaller` API alongside the existing `createEcosystem` factory. All v0.1.x behavior preserved when consumers don't configure a `MemoryRecorder`. See [Retry-then-flag mode](#retry-then-flag-mode-v2-002) below.

## What it does

runcor-substrate installs at the engine level and wraps every LLM call with:
1. **The 10 Laws** — behavioral rules that govern all agent reasoning (~120 tokens, cached)
2. **A reality slice** — relevant entities from the [data cube](https://github.com/runcor-ai/runcor-data) per call
3. **A discernment gate** — 10 post-call checks that pass, modify, block, or escalate outputs

Agents don't configure it, can't override it, and don't know it's there.

```
┌─────────────────────────────────────────────┐
│ ECOSYSTEM (installed on engine, invisible)  │
│  Laws (~120 tokens, cached)                 │
│  Reality slice (~200-500 tokens, per call)  │
│                                             │
│  ┌───────────────────────────────────────┐  │
│  │ AGENT (doesn't know ecosystem exists) │  │
│  │  R++ spec, Memory, Plan, Event        │  │
│  └───────────────────────────────────────┘  │
│                                             │
│ DISCERNMENT GATE (post-call, invisible)     │
│  10 checks → pass / modify / block / esc.   │
└─────────────────────────────────────────────┘
```

## The 10 Laws

| # | Law | Instruction |
|---|-----|-------------|
| 1 | Reality | Only reference entities present in REALITY. Never assume facts not provided. |
| 2 | Translation | State source for external data. Flag format conversions. |
| 3 | Judgment | State evidence before proposing actions. No unsupported pattern matching. |
| 4 | Constraint | Follow the agent spec exactly. No deviations. |
| 5 | Feedback | State observable success/failure criteria for every proposed action. |
| 6 | Memory | Reference relevant memories. State explicitly if none exist. |
| 7 | Compounding | Prefer current strategy. Justify any direction change. |
| 8 | Cost-Value | State action cost. Recommend lower-cost alternatives at 80%+ outcome. |
| 9 | Simplicity | Choose fewest dependencies. Justify added complexity. |
| 10 | Uncertainty | State confidence levels. Flag data gaps. Never assume. |

These are not aspirational principles. They are failure modes observed during construction. Each exists because the system broke when violated.

## Install once, govern everything

### Legacy API (v0.1.x consumers)

```typescript
import { createEngine } from 'runcor';
import { createEcosystem } from 'runcor-substrate';
import { DataCube } from 'runcor-data';

const engine = await createEngine({ ... });
const dataCube = new DataCube({ dbPath: './data.db' });

// Install once. Done. Everything is governed.
const eco = createEcosystem({ dataCube });
eco.install(engine);
```

### Class-based API (v0.2.0+)

```typescript
import { createEngine } from 'runcor';
import { Substrate } from 'runcor-substrate';
import { DataCube } from 'runcor-data';
import { MemorySystem } from 'runcor-memory';

const engine = await createEngine({ ... });
const dataCube = new DataCube({ dbPath: './data.db' });
const memory = new MemorySystem({ db: ... });

const substrate = new Substrate({
  dataCubeReader: dataCube,
  memory,           // engages retry-then-flag mode (FR-019b–FR-019g)
  // layers: [...]  // pass V2's full canonical 7-layer set; defaults to [LawsLayer, RealityLayer]
});

substrate.installer.install(engine);
console.log(substrate.installer.isInstalled(engine)); // true

// substrate.installer.uninstall(engine);  // for tests + cleanup paths
```

Agents don't configure it, can't override it, and don't know it's there.

## Discernment gate

Every LLM output goes through 10 checks — one per law. Code-first (fast, deterministic), LLM-second (only when inconclusive).

| Check | Code-first approach | Severity |
|-------|---------------------|----------|
| Reality | String match entity IDs against reality slice | Critical |
| Translation | Regex for source citations | Warning |
| Judgment | LLM-evaluated reasoning quality | Warning |
| Constraint | Schema validation, non-empty output | Critical |
| Feedback | Keyword scan for success/failure criteria | Warning |
| Memory | Check if memories referenced | Warning |
| Compounding | Check for unjustified direction changes | Warning |
| Cost-Value | Check for cost consideration | Warning |
| Simplicity | LLM-evaluated alternative analysis | Advisory |
| Uncertainty | Regex for confidence markers | Warning |

### Outcomes

- **Pass** — output executes as proposed
- **Modify** — discernment rewrites to fix issues *(legacy mode only; retry-then-flag mode treats `modify` as `re-ask` to avoid bypassing Principle V — substrate must not edit agent output)*
- **Block** — rejected (critical law violation or too many failures)
- **Escalate** — held for human review *(retry-then-flag mode: terminates the retry loop immediately on first occurrence and rolls into `flag`)*
- **Flag** *(v0.2.0+ additive)* — retry exhaustion outcome at the cycle level. Substrate writes a `discernment_flag` MemoryNode + emits a `discernment_flagged` event + returns the best-of-three response. The cycle proceeds; the flag is the audit trail.

### Configuration

```yaml
# discernment.yaml
mode: moderate
thresholds:
  block_on_fail_count: 3
  escalate_on_fail_count: 2
overrides:
  reality: { severity: critical }
  constraint: { severity: critical }
  uncertainty: { severity: warning }
  simplicity: { severity: advisory }
```

## Retry-then-flag mode (V2-002)

Engaged when `EcosystemConfig.memory` (or `SubstrateOptions.memory`) is provided. Replaces the legacy single-evaluation flow with a 3-attempt feedback-driven re-ask loop.

```
attempt 1:  call → gate verdict
              ├─ pass  → return immediately
              ├─ modify or block → append failed-Law id + reason to next prompt as feedback,
              │                    consume retry slot, loop
              └─ escalate → terminate loop, go straight to flag

attempt 2:  same algorithm, with prior verdict feedback injected

attempt 3:  same algorithm; on non-pass → exhaust to flag

exhaustion: write `discernment_flag` MemoryNode via memory.record(...) with tags
            ['discernment_flag', 'law:<id>'] and R=0.8;
            emit `ecosystem:discernment_flagged` event on engine event bus;
            return best-of-three response (substrate-internal severity:
            pass(0) < modify(1) < escalate(2) < block(3); ties → latest attempt).
```

**Why retry-then-flag and not fail-fast.** Halting a 1000-cycle autonomous experiment on a single bad output is catastrophic for the experimental signal. Pure escalate (return without persisting an artifact) fails the audit-trail requirement. Retry-then-flag preserves both gate enforcement (every call is still 3× gated) and forward progress.

**Verdict mapping (additive, not breaking).** The substrate's existing `Outcome` union (`pass | modify | block | escalate`) is preserved unchanged. `flag` is a new additive variant produced only at cycle exhaustion. V2-side adapters map: `modify → re-ask`, `block → re-ask` (then `flag` on attempt 3), `escalate → flag` immediately.

**Telemetry events.** Per-attempt `ecosystem:discernment` events fire as in legacy mode. On exhaustion, an `ecosystem:discernment_flagged` event payload contains the full `attempts[]` audit trail, `flagNodeId`, `failedLawId`, and the returned response text.

**Custom layer registration.** Pass `layers: PromptLayer[]` to `new Substrate({ ... })` to register the full canonical 7-layer set (laws, reality, drives, goals, identity, capabilities, memory_recall). Default is `[LawsLayer, RealityLayer]`. The cognitive layers (drives, goals, identity, capabilities, memory_recall) are V2-side — substrate provides the registry, V2 provides the layer implementations.

## Setup

```bash
npm install runcor-substrate
```

## Testing

```bash
npm test                          # Full suite: laws, prompt-stack, installer, discernment-gate (126 tests)
npm run test:laws                 # Laws + reality + legacy prompt-stack + ecosystem (27 tests)
npm run test:prompt-stack         # PromptStack + LawsLayer + RealityLayer + FR-076b (29 tests)
npm run test:installer            # SubstrateInstaller lifecycle + retry-then-flag + best-of-three (44 tests)
npm run test:discernment-gate     # Gate verdicts + ATTEMPT_SEVERITY + bestOfAttempts (26 tests)
npm run test:discernment          # LLM-evaluated discernment (needs OPENAI_API_KEY)
```

## File structure

```
src/
  types.ts              — All type definitions (incl. PromptLayer / LayerContext / MemoryRecorder / AttemptRecord, v0.2.0)
  laws.ts               — Load + cache compiled laws
  reality.ts            — Query data cube for reality slices
  prompt-stack.ts       — Legacy wrapSystemPrompt + new PromptStack registry + LawsLayer / RealityLayer (v0.2.0)
  discernment-gate.ts   — 10 checks (code-first, LLM-second)
  installer.ts          — Legacy createEcosystem factory
  substrate.ts          — Class-based Substrate + SubstrateInstaller with isInstalled / uninstall (v0.2.0)
  retry-then-flag.ts    — Shared 3-attempt loop + feedback injection + flag-MemoryNode write (v0.2.0)
  index.ts              — Public exports
config/
  ecosystem.yaml        — The 10 laws as LLM instructions
  discernment.yaml      — Thresholds and severity overrides
specs/
  evaluate-action.rpp   — R++ spec for LLM-evaluated discernment checks
tests/
  run-all.ts            — Test runner (spawns each test file in its own process)
  test-laws.ts          — 27 tests (laws, reality, legacy prompt-stack, createEcosystem)
  test-prompt-stack.ts  — 29 tests (PromptStack + default layers + FR-076b cycle-0 contract)
  test-installer.ts     — 44 tests (SubstrateInstaller lifecycle + retry-then-flag)
  test-discernment-gate.ts — 26 tests (gate verdicts + severity + bestOfAttempts)
```

## Dependencies

- [runcor](https://github.com/runcor-ai/runcor) (peer) — the AI runtime engine
- [runcor-data](https://github.com/runcor-ai/runcor-data) — data cube for reality slices
- [runcor-memory](https://github.com/runcor-ai/runcor-memory) — memory context for discernment
- [yaml](https://github.com/eemeli/yaml) — config loading

## License

MIT
