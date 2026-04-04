# runcor-substrate

The substrate layer for the [runcor](https://github.com/runcor-ai/runcor) AI runtime. Laws, reality, and discernment — the invisible layer underneath that agents can't see and can't bypass.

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

```typescript
import { createEngine } from 'runcor';
import { createEcosystem } from 'runcor-substrate';
import { DataCube } from 'runcor-data';

const engine = await createEngine({ ... });
const dataCube = new DataCube({ dbPath: './data.db' });

// Install once. Done. Everything is governed.
const eco = createEcosystem({ dataCube });
eco.install(engine);

// These agents have NO IDEA the ecosystem exists.
engine.register('ceo', ceoHandler);
engine.register('sales', salesHandler);
```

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
- **Modify** — discernment rewrites to fix issues
- **Block** — rejected (critical law violation or too many failures)
- **Escalate** — held for human review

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

## Setup

```bash
npm install runcor-substrate
```

## Testing

```bash
npm test                      # Laws, reality, discernment tests (no API key needed)
npm run test:discernment      # Full discernment with LLM checks (needs OPENAI_API_KEY)
```

## File structure

```
src/
  types.ts              — All type definitions
  laws.ts               — Load + cache compiled laws
  reality.ts            — Query data cube for reality slices
  prompt-stack.ts       — Assemble: Laws + Reality + Agent context
  discernment-gate.ts   — 10 checks (code-first, LLM-second)
  installer.ts          — eco.install(engine) — engine-level hook
  index.ts              — Public exports
config/
  ecosystem.yaml        — The 10 laws as LLM instructions
  discernment.yaml      — Thresholds and severity overrides
specs/
  evaluate-action.rpp   — R++ spec for LLM-evaluated discernment checks
```

## Dependencies

- [runcor](https://github.com/runcor-ai/runcor) (peer) — the AI runtime engine
- [runcor-data](https://github.com/runcor-ai/runcor-data) — data cube for reality slices
- [runcor-memory](https://github.com/runcor-ai/runcor-memory) — memory context for discernment
- [yaml](https://github.com/eemeli/yaml) — config loading

## License

MIT
