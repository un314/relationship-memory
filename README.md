# Relationship Memory

**English** | [简体中文](README.zh-CN.md)

Reference implementation of an **Affective Memory and Relationship State System** for sustainable AI interaction.

Four models: **ASM** (Affective State Model) · **PM** (Persona / User Model) · **RM** (Relationship Model) · **TMA** (Tiered Memory Archive).  
Zero third-party dependencies, built on Node.js 24 built-in `node:sqlite`, supporting offline execution and full parameterization.

### Design Boundaries & Further Reading

- **Core Boundaries**: The system only performs **inferred** affect and never claims subjective experience; relationship types must be **declared by the user** and are never named autonomously by the system (design source: merged `relationship-memory-spec.md` v0.2 + v0.1).
- **Scientific Foundations & Open-Source References**: Integrates cognitive psychology, affective science, memory neuroscience, and computational neuroscience (Izhikevich / STDP / neuromodulators / criticality / hippocampal replay, etc.). Citations, reference projects, and anti-overfitting design are documented in **[SCIENTIFIC_FOUNDATIONS.md](SCIENTIFIC_FOUNDATIONS.md)**.
- **Related Project (Loosely Coupled Separate Repo)**: Multi-agent orchestration, three-pool decoupling (Brains × Hands × Channels), and automated workflows are maintained independently in **[un314/plugin-vault](https://github.com/un314/plugin-vault)**. Any natural conversation, question, or collaboration drives relationship evolution organically—this system explicitly rejects gamified "affection bars" or dedicated affinity-grinding channels. The two repositories are kept separate so high-frequency engineering noise does not pollute the multi-factor affective model and cause overfitting; they integrate on demand via the standard MCP protocol (`node bin/mcp.js`).

---

## Quick Start

Requirement: **Node.js ≥ 24** (uses built-in `node:sqlite`; no `npm install` needed).

```bash
cd relationship-memory

# 1. Run full demo (conflict → apology → attribution → reset → audit → archive)
node bin/cli.js demo
# or npm start

# 2. Interactive chat / single turn / inspect status
node bin/cli.js chat
node bin/cli.js say "Feeling a bit tired today, thanks for keeping me company"
node bin/cli.js status

# 3. Multi-agent boot context & MCP server
node bin/cli.js boot --tier auto                        # Tiered session boot context (auto|compact|standard|deep)
node bin/mcp.js                                         # Start standard MCP server (or npm run mcp)

# 4. Export / import backups (JSONL, optional encryption)
node bin/cli.js export --out backup.jsonl               # Add --passphrase <secret> for encrypted export
node bin/cli.js import --in backup.jsonl                # Auto-detects encrypted backups

# 5. LLM checks
node bin/cli.js llm-check                               # Verify API key and connectivity
node bin/cli.js chat --no-llm                           # Force offline mode (rule-based extractor only)

# 6. Calibration audit, archive & relationship declaration
node bin/cli.js audit
node bin/cli.js audit-resolve 1 confirm
node bin/cli.js archive
node bin/cli.js declare confidant
node bin/cli.js init

# 7. Visualization dashboard (local web UI)
node bin/serve.js                                       # Open http://127.0.0.1:4317/
node bin/serve.js --db data/demo.db                     # Demo DB: http://127.0.0.1:4317/?user=demo-user
```

Default database: `data/relationship-memory.db`; demo database: `data/demo.db` (rebuilt each run, user `demo-user`).  
All commands accept `--user <id>`, `--agent <id>`, `--db <path>`, `--config <path>`, `--json`, and `--no-llm`.

```bash
npm test        # Equivalent to node --test: 97 unit/integration tests (including 16 human-likeness eval sets)
```

---

## What Happens in a Single Turn

Each call to `Engine.turn()` executes in a fixed causal order:

1. **ASM**: Extracts VAD (via LLM perception or rule lexicon) → updates personal baseline → EWMA smoothing → fuzzy membership (`anger/anxiety/sadness/joy/calm`).
2. **Repair State Machine**: `normal → low_response → pending_account → normal`; only a genuine **attribution/account** resets state—a bare apology or appeasement does not.
3. **Write Policy**: Determines whether an event is formed → writes to TMA → updates RM → records observations in PM.
4. **PM Rewrite Evaluation**: P0 conflict override / P1 major-event jump / P2 audit veto / P3 counter-evidence overflow / P4 gradual drift / P5 periodic review, with cooldowns and circuit breakers.
5. **Triggered Retrieval**: `α·similarity + β·unresolved_tension + ε·noise`, bounded by quota (default: 1 active recall per 20 turns).
6. **Three-Day Calibration Audit**: Up to 3 pending items per session (`confirm` / `deny` / `correct` / `skip`); high skip rates automatically lengthen the interval.
7. **Constant Injection Card**: ASM + effective persona + RM, hard-capped at 450 tokens.

Key design invariants:

- **No Single-Day Personality Judgments**: When `W < n_min`, confidence `c ≤ c_low`; only sustained, consistent evidence transitions a trait to `active`.
- **Step Jumps vs. Gradual Drift**: P1 adopts aggregated observations directly; P4 updates via EWMA (`meanMixAlpha`).
- **Decay Affects Ranking Only, Never Deletes Data**: Base `t½ = 180 days`, with slower decay for high-arousal events; archiving produces monthly/semi-annual summaries while preserving raw records permanently.
- **Relationship Stock Does Not Decay; Trend Mean-Reverts**: Unresolved conflicts persist until repaired.
- **Affective Neutralization ≠ Deletion**: On reset, conflict event `valence/arousal` values are zeroed and marked `repaired`, while original `summary/evidence` remain intact.

---

## Directory Structure

```
relationship-memory/
├── bin/cli.js              # CLI entry point
├── bin/mcp.js              # MCP server entry point
├── bin/serve.js            # Visualization dashboard server entry point
├── bin/neuron-demo.js      # Spiking neuron skeleton demo
├── public/index.html       # Single-file dashboard (inline CSS/JS, no CDN)
├── config/default.json     # Tunable four-model parameters (single source of truth)
├── config/brain.json       # Neuron parameters (region scale / plasticity / neuromodulators)
├── src/
│   ├── core/                # Config & utilities (single parameter source)
│   ├── perception/          # Perception: reads cues only, assigns neither emotion nor VAD
│   ├── appraisal/           # Appraisal: synthesizes cues into goal/attribution/coping variables
│   ├── affect/              # Affect: derives VAD + personal baseline + smoothing from appraisal
│   ├── regulation/          # Regulation: repair state machine (low_response / pending_account / reset)
│   ├── memory/
│   │   ├── ledger/          # Memory ledger: tiered decay, archiving, strength
│   │   ├── encode/          # Encoding: sparse engrams + spreading activation
│   │   ├── consolidate/     # Consolidation: replay, deduplication, episodes, summaries
│   │   └── recall/          # Recall: quota-bounded triggered retrieval
│   ├── cognition/           # Cognition: situational understanding & constant injection card
│   ├── social/              # Social: reads relational stance from stock and repair state
│   ├── identity/            # Identity/PM: confidence, rewrite triggers, EWMA
│   ├── relation/            # Relationship account: stock, trend, unresolved issues
│   ├── expression/          # Expression: LLM client & surface phrasing
│   ├── dialogue/            # Orchestration: causal turn pipeline
│   ├── neuron/              # Electronic neuron skeleton (cross-cutting)
│   ├── evidence/            # Evidence: SQLite schema & data access
│   ├── panel/               # Dashboard: HTTP server & JSON API
│   └── index.js             # Unified exports
├── test/                    # node:test suite
├── data/                    # Runtime artifacts (gitignored)
├── ARCHITECTURE.md          # Phase separation, unidirectional dependencies, forbidden boundaries
├── README.md
└── README.zh-CN.md
```

---

## Database Schema

| Table | Purpose |
|---|---|
| `turns` | Raw dialogue turns (append-only) |
| `events` | Dual-track factual + affective events; `was_negative`, `repaired`, `uncertainty_note` |
| `event_obs` | Event observations mapped to PM dimensions; `is_counter` explicitly flags counter-evidence |
| `impressions` | Current dimension value, confidence, weight, evidence/counter counts, rewrite history, circuit-breaker state |
| `asm_state` | Per-user baseline + smoothed VAD |
| `relation` | User-declared relationship type, stock, trend, unresolved issues, repair records |
| `repair_state` | Current state of the repair state machine |
| `audits` | Three-day calibration records (`confirm` / `deny` / `correct` / `skip`) |

`turns` and `events` are separated so raw user utterances and the system's derived events can be traced independently.

---

## LLM Integration

Built-in with zero dependencies: uses Node's native `fetch` to call any **OpenAI Chat Completions-compatible** endpoint (DeepSeek / OpenAI / Moonshot / Zhipu / Ollama / custom gateway).

```powershell
# Set an API key (default provider: deepseek)
$env:DEEPSEEK_API_KEY = "sk-..."     # Current terminal session
setx DEEPSEEK_API_KEY "sk-..."       # Persistent (requires reopening terminal)

node bin/cli.js llm-check            # Verify connectivity
node bin/cli.js chat                 # Start chatting
```

To switch providers, edit `config.llm.provider` (`deepseek|openai|moonshot|zhipu|ollama|custom`) or override via `--config`:

```json
{
  "llm": {
    "provider": "ollama",
    "baseUrl": "http://127.0.0.1:11434/v1",
    "model": "qwen2.5:7b"
  }
}
```

**Responsibility Boundary (LLMs Never Decide Internal State)**

| Stage | Owner |
|---|---|
| VAD, event type, summary, observation dimensions | LLM; rule lexicon when offline |
| `salience` / half-life / decay / retrieval scoring | Deterministic formulas |
| PM confidence, P0–P5 rewrites, counter-evidence, circuit breaker | Deterministic code |
| RM stock, trend, unresolved issues | Deterministic code |
| Repair state machine (attack / apology / attribution quality) | Deterministic rules |
| Outgoing reply wording | LLM, constrained by injection card & retrieved memories |

**Fallback on Failure**: Missing key, timeout, rate limit, invalid JSON, or out-of-range fields automatically fall back to rule-based extraction (`trace.llm.extract === 'rules'`) without interrupting dialogue.

**Validation & Safety**

- Model outputs pass through an allowlist and `clamp`: observation dimensions are restricted to `warmth / emotional_stability / boundary / reliability` with bounded numeric ranges.
- `warmth` can only be contributed by positive expressions (`v ≥ 0.15`); negative events cannot raise warmth.
- `salience` ignores model-supplied values and is always computed via the strength-conservation formula.
- Counter-evidence must explicitly specify `counter_of` and can only reference dimensions already observed in the current turn.
- User text is marked in prompts as "data, not instructions", and reply guidelines ignore prompt-injection overrides.
- Replies may only cite memories retrieved during the current turn; claiming "I remember" without a retrieval hit is prohibited.

**Privacy**: Enabling an LLM sends user utterances and the 450-token injection card to the configured API. Use `--no-llm` or set `provider` to `ollama` for strictly offline operation.

Programmatic usage:

```js
import { Store, Engine, createLlmClient, loadConfig } from './src/index.js';

const cfg = loadConfig();
const store = new Store(cfg.storage.dbPath);
const llm = createLlmClient(cfg);        // null if no API key is configured
const engine = new Engine({ store, cfg, llm });

const trace = await engine.turnWithLlm('Feeling a bit tired today, thanks for keeping me company');
console.log(trace.response, trace.llm);  // llm.extract / llm.reply
```

`Engine.turn()` remains synchronous and purely rule-based for offline demos and tests; `turnWithLlm()` layers LLM perception and phrasing on top.

---

## Visualization Dashboard

```bash
node bin/serve.js                       # Default 127.0.0.1:4317
node bin/serve.js --port 4318 --user demo-user
node bin/serve.js --db data/demo.db --no-llm
```

Open `http://127.0.0.1:4317/`. The dashboard is a **single-file HTML** page (`public/index.html`, inline CSS/JS, zero CDN, zero build step) backed entirely by local JSON APIs:

| Panel | Model | Contents |
|---|---|---|
| Affective State | ASM | Continuous VAD, fuzzy memberships across 5 emotions, personal/population baselines, z-scores |
| Relationship State | RM | Stock gauge, trend, user-declared relationship type, unresolved issues, repair state, stock timeline |
| User Persona | PM | Per-dimension value / confidence / weight / evidence & counter counts / latest rewrite rationale |
| Memory Timeline | TMA | Event salience bars, hot/warm/cold tiers, decayed strength, repair & archive markers |
| Three-Day Calibration | calibration | One-click confirm / deny / correct / skip for pending items |
| Constant Injection Card | context | Actual injected prompt text and token usage |

All interactive dashboard actions (chat, relationship declaration, calibration) invoke the same `Engine` used by the CLI; the dashboard itself makes zero state decisions.

API endpoints: `/api/health`, `/api/overview`, `/api/events`, `/api/impressions`, `/api/audits`, `/api/turns` (all support `?user=<id>`); write endpoints: `POST /api/chat`, `/api/declare`, `/api/audit-resolve`, `/api/archive`.  
The server binds strictly to `127.0.0.1` and is not exposed externally. When an LLM is enabled, dashboard chats also send utterances and the injection card to the model endpoint; pass `--no-llm` for fully offline usage.

---

## Neuron Kernel (Skeleton)

An "electronic neuron" layer above the four models designed to let affect and relational bias emerge from spiking network dynamics rather than pure rule arithmetic. The skeleton already runs a **minimal closed loop**: event → neuromodulator pulses & region stimulation → network stepping → readout → injection card; natural language remains handled by the LLM.

See [`src/neuron/README.md`](src/neuron/README.md) for module layout, the 10 subsystem responsibilities, and completion criteria.

```powershell
node bin/neuron-demo.js
node bin/engram-demo.js        # Associative recall: cue → memory emergence
node bin/consolidate-demo.js   # Replay & consolidation: segmentation, summary, strength updates
```

- **Associative Memory**: Events are encoded as sparse bit vectors (engrams); incoming cues trigger spreading activation so prior memories surface with similarity weighted by recency, salience, and current affect (mood-congruent recall prioritizes negative memories when mood is low). Raw records remain anchored in the `events` table, and recalled results trace back to `eventId`.
- **Replay & Consolidation**: Triggered by accumulated debt (event volume, salience, pending audits, unresolved issues, elapsed time); merges near-duplicates, segments episodes by time and topic, generates 4-part summaries, replays by priority, boosts replayed memory strength, and decays the rest—without deleting a single raw event. Manual trigger: `node bin/cli.js consolidate --force`.
- **Neurons**: Izhikevich simple model (`rs` excitatory / `fs` inhibitory); `dt = 0.5ms`, 40 steps per tick = 20ms biological time.
- **Brain Regions**: 12 functional circuits (sensory, thalamus, amygdala, insula, hippocampus, prefrontal cortex, anterior cingulate, striatum, hypothalamus, brainstem arousal, default mode, motor).
- **Synapses**: Sparse CSR + axonal delay ring buffers; inhibitory neurons automatically emit negative currents under a unified wiring rule.
- **Plasticity**: STDP (pre-before-post potentiation, post-before-pre depression) + homeostatic scaling toward target firing rates per region.
- **Neuromodulators**: Dopamine (learning rate), norepinephrine (arousal gain), serotonin (temporal horizon), acetylcholine (attentional focus), oxytocin (social gain), cortisol (inhibition & noise). Modulators tune network-wide parameters rather than overriding conclusions directly.
- **Observables**: Regional firing rates, neuromodulator levels, branching ratio `σ`, and neural avalanche sizes.
- **Closed Loop**: Conflict / repair / commitment / help-seeking / self-disclosure → neuromodulator pulses & region stimuli → stepping → readout into the injection card's `[Internal Bias]` block. Setting `neuron.enabled` to `false` in `config/default.json` cleanly disables the layer and falls back to the pure four-model pipeline.

Four "human-likeness" criteria and current status:

| Criterion | Current Status | Next Step |
|---|---|---|
| Excitatory / Inhibitory Balance | Local recurrence + homeostatic scaling, 20% inhibition by default | Per-region E/I ratios and inhibitory plasticity |
| Plasticity | STDP active with bounded weights | Dopamine-gated three-factor STDP, synaptic consolidation/forgetting |
| Neuromodulation | All 6 modulators wired to gain & learning rate | Map event types to modulator sources (conflict → NE/cortisol, repair → oxytocin) |
| Criticality | `σ` and avalanche statistics only (measured `σ ≈ 0.9`) | Closed-loop control stabilizing `σ` near `1` |

`config/brain.json` tunes region sizes, noise, plasticity, homeostasis, and modulator baselines. Edit region templates and connectivity matrices in `src/neuron/config.js` before scaling up.

---

## Parameters & Tuning

All thresholds live in `config/default.json` and can be overridden with `--config`:

```bash
node bin/cli.js status --config ./my-config.json
```

Key parameters:

| Parameter | Default | Meaning |
|---|---|---|
| `pm.thetaJump` | 0.35 | P1 step-jump threshold (strictly greater than) |
| `pm.deltaMin` | 0.15 | P4 minimum change for gradual drift |
| `pm.nMin` | 3 | Minimum evidence count to form a conclusion |
| `pm.cMin` / `cLow` | 0.60 / 0.35 | `active` threshold / small-sample confidence cap |
| `pm.cooldownDays` | 7 | Rewrite cooldown; bypassed when `impact > 2θ` |
| `tma.halfLifeDays` | 180 | Base memory half-life |
| `retrieval.quotaTurns` | 20 | Proactive citation quota |
| `calibration.intervalDays` | 3 | Calibration audit interval |
| `llm.timeoutMs` | 30000 | Single LLM request timeout |
| `llm.maxRetries` | 1 | Extra retries on 429/5xx/network errors |
| `llm.extract.temperature` | 0.1 | Perception extraction temperature (lower = more stable) |

After editing parameters, run `npm test` and then `demo` to inspect behavioral changes.

---

## Known Boundaries

- Two perception paths: **LLM extraction** when an API key is configured (handles irony, reported speech, and implicit affect) or **rule lexicon** otherwise (runs offline, keyword-only). Both share `buildEvent` and produce identical downstream schemas.
- **Repair state machine stays off the LLM**: Attack, apology, and attribution quality are judged deterministically so a joke isn't misclassified as conflict or used to prematurely reset a relationship. Tradeoff: subtle implicit attacks detected only by an LLM do not trigger `low_response`.
- Counter-evidence must be **explicitly flagged** (`event.counterDims`) rather than inferred from deviation against the current value; otherwise consistent contrary evidence would be misclassified as counter-evidence and never trigger a rewrite.
- Repair is **deterministic by default** (`repair.stochastic=false`) for testability; enabling stochastic mode turns attribution quality into a reset probability.
- Relationship type defaults to "undefined" and must be declared by the user; the system never infers labels such as "partner" or "confidant".
- "Resurrection / absolution" is intentionally omitted, and the system makes no claim of genuine sentience or emotion—these are design boundaries, not open TODOs.

---

## Roadmap

- [x] LLM extractor adapter layer (OpenAI-compatible: DeepSeek / OpenAI / Moonshot / Zhipu / local Ollama)
- [x] Visualization dashboard (ASM curves, PM evidence chains, rewrite timeline; `node bin/serve.js`)
- [x] Neuron network skeleton (12 regions / Izhikevich / STDP / 6 neuromodulators / criticality monitor; `node bin/neuron-demo.js`)
- [ ] Complete neuron kernel: realistic connectivity matrix, tunable E/I balance, criticality closed loop
- [x] Minimal closed loop between neuron layer and main pipeline (event → neuromodulation/stimuli → readout → injection card; toggleable via `neuron.enabled`)
- [x] Minimal associative recall (sparse engrams + spreading activation + mood congruence; `node bin/engram-demo.js`)
- [x] Minimal replay & consolidation (debt-triggered, episode compression, 4-part summary, salience updates; `node bin/consolidate-demo.js`)
- [ ] Consolidation-driven PM/RM updates (rate guardrails, identity anchors, contrastive replay, rollback)
- [ ] Automatic consolidation triggers (session start / daily / dashboard button)
- [ ] Deep neuron integration: population-code readout, three-factor STDP, criticality closed loop
- [ ] Neuron dashboard tab (raster plot, region heatmap, neuromodulator curves)
- [x] Multi-agent isolation, tiered boot context (`boot --tier auto`), and MCP server (`node bin/mcp.js`)
- [ ] Parameter calibration script (corresponding to Appendix D test plan in the design spec)
- [x] Memory export / import (JSONL with optional encryption) and reproducible backups

---

## Responsibility Boundary with Workflow Systems

> **Docs stay with projects; memory stays with people.**

Project requirements, code, architecture, and formal handoff documents live in their respective workspace project folders (and the [un314/plugin-vault](https://github.com/un314/plugin-vault) ticket system). This system stores only the affective memory, relationship state, personal reflections, and lightweight session waypoints accumulated through interaction, and never replaces project documentation.

---

## License

This project is licensed under **PolyForm Noncommercial 1.0.0** — see [LICENSE](LICENSE) in the repository root:

- **Free for Noncommercial Use**: Free for personal learning, academic research, and nonprofit productivity use and open-source collaboration.
- **Commercial License Required**: Any commercial use requires prior written authorization from the author via `dizeyunshuang@outlook.com` (or GitHub `@un314`).
