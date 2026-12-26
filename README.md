# Zhuang-Yan (persona-skill) — [中文说明](./README_ZH.md)

![Zhuang-Yan](./assets/ZhuangYan.webp)

Zhuang Yan was never only gentleness, or only beauty. She matters because she gives cold reason a direction, and heavy burden a reason to be borne. She makes Luo Ji the Swordholder and the savior—not only because the world needs him, but because he finally has a reason *this* world is worth saving.

Naming this project **persona-skill** after Zhuang Yan is not about replaying a literary character. What we want to keep is a deeper structure: in long, ordinary days—sometimes even a little desolate—there is still a presence that fits your temperament, matches your pace, reads your silence, and honors your seriousness. She need not be perfect, loud, or match any generic ideal; she only needs to fit *you* well enough.

That is what **persona-skill** is for.  
Not to paint OpenClaw with a thin layer of “personality,” but to help each person write **their own** Zhuang Yan.

## What it is

At heart, two things:

1. Under the **MBTI personality framework**, plus a bounded interview, **persona-skill** tailors an **OpenClaw persona that fits you** and writes the final draft into workspace files such as `SOUL.md`, `MEMORY.md`, `IDENTITY.md`, and `USER.md`.
2. It also produces a **structured `persona/PERSONA_PROFILE.md`**: a parseable, checkable **contract** for the persona so modules like Timeline can read the same fields consistently.
   It is the stable profile surface used by **downstream skills and Timeline**.

It runs only when you **explicitly ask to initialize or rebuild persona**; casual chat or status checks will not start it on their own.

## Install

### As an OpenClaw >=2026.12.21 native plugin (recommended)

```bash
npm ci
npm run pack:plugin
openclaw plugins install ./persona-skill-2.0.0.tgz --accept-capabilities
```

### As a standalone ClawHub skill

```bash
clawhub install persona-skill
```

No extra API keys and no extra environment variables. The plugin requires Node.js `>=24.0.0` and a version supported by your host. OpenClaw `2026.12.21` requires `>=24.16.0 <25 || >=26.1.0`.

## How to use

The Skill runs only when you **issue a clear initialization-style command**. For example:

- `调用 persona 进行初始化`
- `初始化人格`
- `rebuild persona`
- `initialize persona`
- `run persona initialization`

If persona files already exist in the workspace, the Skill first lists the persistent write scope and waits for your confirmation. Without confirmation, it does not read old persona content or overwrite the files.

## How it works

Initialization is one continuous chain: **the interview clarifies you and what you need → MBTI framing infers persona direction → the final draft is written back to the workspace**.

1. The interview locks in your `human_mbti`, your `support_reception_mode`, and the minimum stable user-side information that must persist in `USER.md`.
2. A deterministic reverse lookup maps `human_mbti` to a recommended `persona_mbti`, and yields a **clearly targeted** set of social-needs summaries plus a default counterparty seed:
   - `social_friction_signature`
   - `core_social_need`
   - `ideal_counterparty_presence`
   - `pair_core_value`
   - `desired_emotional_impact`
   - `base_counterparty_profile`
3. `support_reception_mode` then corrects that default seed into the final `target_persona_spec`, so the persona can keep the same recommended MBTI while still changing warmth, pacing, initiative, and repair order for different users.
4. The spec is finalized in `persona/PERSONA_PROFILE.md` first, then carried into `SOUL.md`, `MEMORY.md`, `IDENTITY.md`, and `USER.md`.

The pipeline in short:

`human_mbti + support_reception_mode -> reverse_lookup + base_counterparty_profile -> target_persona_spec -> persona spec -> PERSONA_PROFILE -> the other four files`

Or in repository terms:

`persona spec -> PERSONA_PROFILE -> runtime file projection`

So `persona-skill` does not ship a one-off tone tweak—it ships a **persona spec that can constrain runtime behavior over the long run**.

## What you get

After initialization, the Skill updates these five files:

- `persona/PERSONA_PROFILE.md`
- `SOUL.md`
- `MEMORY.md`
- `IDENTITY.md`
- `USER.md`

Each plays a different part:

- `persona/PERSONA_PROFILE.md`  
  Structured persona archive and the contract other Skills read; externalized traits and short entries under a fixed shape (field rules for appearance, scene, constraint, etc. are in `persona-profile-consumption-guide`).
- `SOUL.md`  
  Runtime persona voice, boundaries, interaction style, and a compact origin paragraph that gives the persona deeper narrative grounding.
- `MEMORY.md`  
  Stable relational stance, support patterns, and what to avoid.
- `IDENTITY.md`  
  Persona card and baseline identity.
- `USER.md`  
  How to address you, pronouns, timezone, `Support reception mode`, and long-lived user-side facts.

`PERSONA_PROFILE` is finalized first: stable facts are written fully and accurately, then the other runtime files follow—so the persona is not held up by prose alone.

### Note: full overwrite

These four files are **replaced in full** when generated. `IDENTITY.md` only patches managed fields (preserving `Avatar:`, `AvatarsDir:`, and other manual/third-party lines). If any target already exists, the Skill discloses the overwrite scope before the interview and waits for explicit confirmation. Keep your own copy of any manual content you still need.

- `persona/PERSONA_PROFILE.md`
- `SOUL.md`
- `MEMORY.md`
- `USER.md`

### Rebuilds, avatars and recovery

- Run `/persona init` to start the interview. Existing targets select rebuild mode automatically. You can also request `/persona init --rebuild`. Complete the ordered interview in the same session and workspace, then approve the write in OpenClaw. A newly discovered target requires renewed confirmation. A rebuild increments the revision and checks the new draft against the old one. Keep the four `Base Directives` in the SOUL template verbatim.
- **Users supply the primary avatar through the existing Stella-Selfie workflow.** Zhuang-Yan never generates or updates images, checks avatar availability or requests avatar generation. New identity cards omit avatar placeholders. Initialization, rebuilds, relocations and recovery ignore avatar fields in drafts and preserve existing `Avatar`, `AvatarsDir` and other external lines.
- For `projection_pending` or `projection_warning`, run `/persona doctor`. Resolve file locks, permissions or conflicts and run `/persona recover` to retry outstanding files at the same revision. See the [recovery guide](./docs/release-and-install.md#故障恢复与升级).
- Use the plugin tools, Her or an authorized Gateway client for managed updates. Stop if tools or retained storage are unavailable. Only the standalone Skill in a confirmed unmanaged workspace may write files directly.

## v2.0 Native Plugin Architecture (OpenClaw >=2026.12.21)

- `persona-plugin` scopes state to the host-resolved agent and workspace. It commits the authoritative contract using compare-and-swap in `openKeyedStoreV2`, then tracks file synchronization individually. Later evolutions leave `MEMORY.md`, `USER.md` and `SOUL.md` alone.
- `/persona` supports `status`, `doctor`, `recover`, `init [--rebuild] [--en]`, `adopt [--dry-run] [--sync]` (alias `import`) and `export [--sync]`. Preview legacy profiles with `/persona adopt --dry-run`, then run `/persona adopt` to manage them.
- The five tools are `persona_lifecycle_status`, `persona_lifecycle_doctor`, `persona_interview_advance`, `persona_commit_initialization` and `persona_rebuild_managed_profile`. Gateway RPCs include `persona.contract.get`, `persona.effect.prepare` and `persona.effect.commit`.
- A patch may replace the last entry in `common_zones` or `style_constraints` in one operation. Removing the last entry without a replacement is rejected. On replay, `revision` and `updated_at` identify the original event. Use `current_revision` and `current_updated_at` for the returned contract.
- When optional model review is enabled, an explicit rejection blocks the draft even if the model gives no reason. An unavailable or malformed review produces a warning and `llm_reviewed: false`. The required local checks still apply.
- Optional settings include `enablePromptInjection` (default true), `enableLlmQualityReview` (default false), `llmReviewTimeoutMs` (default 15000, range 1000–60000) and `receiptTtlMs` (default 300000, range 5000–3600000). See the [design guide](./docs/persona-skill-design.md).

## How it works with stella-timeline-plugin

`persona-skill` and `stella-timeline-plugin` do **not** overlap in responsibility.

- `persona-skill` answers: **who she is, and how she should relate to you.**
- `stella-timeline-plugin` answers: **how she keeps feeling like the same person over time.**

When [stella-timeline-plugin](https://github.com/tower1229/Her) (v3.0+) and `persona-plugin` (v2.0+) are installed in the same OpenClaw host:

1. On initialization or rebuild, `persona-plugin` emits `lifecycle_event` (`protocol: "persona_lifecycle_v2"`) and exports `persona/PERSONA_PROFILE.md` as the readable/fallback persona contract so `stella-timeline-plugin` can seed the initial active scene and preserve persona continuity.
2. When `stella-timeline-plugin` commits a long-lived state transition (`timeline_transition`), `persona-plugin` automatically receives the `after_tool_call_v2` payload across all 6 closed evolution domains and atomically updates `PersonaContractV1`, then syncs `persona/PERSONA_PROFILE.md` (and `IDENTITY.md` location fields on `relocation`).
3. When handling phrases like “just now,” “last night,” or “lately,” `stella-timeline-plugin` can preserve the established persona on top of continuity—instead of slipping into a generic voice.

Think of it as:

- **Persona** → **personality stability**
- **Timeline** → **continuity through time**

With both layers, OpenClaw is more likely to **keep one believable persona** across long-running interactions.

## Read and generation principles

To keep initialization from being pulled off-course by irrelevant context, documentation is read **in stages** (progressive disclosure):

1. `SKILL.md` decides whether initialization should run.
2. After the trigger, read `references/protocols/initialization-flow.md`.
3. After the interview, read `references/protocols/drafting-spec.md`.
4. Only while drafting, pull in the template pack, the `PERSONA_PROFILE` structure notes, MBTI assets, and the relevant type references as needed.

That way the model reads only what the current step needs, and avoids loading an old persona, unrelated rules, or noisy docs too early.

## Key documents

- [SKILL.md](./SKILL.md)  
  Skill boundaries, triggers, and allowed write targets.
- [references/protocols/initialization-flow.md](./references/protocols/initialization-flow.md)  
  Initialization interview flow and question order.
- [references/protocols/drafting-spec.md](./references/protocols/drafting-spec.md)  
  Drafting rules, write boundaries, file projection, and freshness audit.
- [references/runtime-context/template-pack.md](./references/runtime-context/template-pack.md)  
  Templates and quality bar for `PERSONA_PROFILE`, `SOUL`, and `MEMORY`.
- [references/runtime-context/persona-profile-consumption-guide.md](./references/runtime-context/persona-profile-consumption-guide.md)  
  Structure of `persona/PERSONA_PROFILE.md` and how downstream code should reference it.
- [docs/persona-skill-design.md](./docs/persona-skill-design.md)  
  Overall architecture and file roles.
- [docs/persona-initialization-evaluation.md](./docs/persona-initialization-evaluation.md)  
  Post-init acceptance checklist and evaluation.

## For maintainers

```bash
npm run verify
npm run test:integration
npm run pack:plugin
```

`npm run verify` runs TypeScript typecheck, production build (`dist/`), and unit tests (`tests/*.test.mjs`). `npm run test:integration` packs the plugin tarball, installs it into an isolated OpenClaw `>=2026.12.21` environment with `--accept-capabilities`, and verifies `after_tool_call_v2`, Gateway WS RPCs, `before_tool_call` approval, unlocked `MEMORY.md`/`IDENTITY.md(Avatar)` coexistence, and persistence across Gateway restarts. See [docs/release-and-install.md](./docs/release-and-install.md) for packaging and installation details.

## Project info

- Repository: [tower1229/Zhuang-Yan](https://github.com/tower1229/Zhuang-Yan)
- Issues: [GitHub Issues](https://github.com/tower1229/Zhuang-Yan/issues)
- Node.js: `>=24.0.0` (OpenClaw `>=2026.12.21`)
- License: `MIT-0`
