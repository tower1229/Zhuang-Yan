# Zhuang-Yan · An interview for your OpenClaw persona

[简体中文](README_ZH.md) · [Documentation](docs/README.md) · [Setup and recovery](docs/release-and-install.md) · [Integration guide](docs/protocols/interaction-preferences/v1/README.md)

<img src="assets/icon.png" alt="Zhuang-Yan" width="80" height="80" align="right">

A guided semantic interview gives your companion a grounded origin, an age-appropriate life stage, a distinct voice, and everyday habits. A complete 5-dimension preference check describes **how you prefer to receive support** (and can be reused in one click on rebuild). An outgoing character can still give you space when you need it.

## First session

The native `persona-plugin` supports OpenClaw `>=2026.12.21`. The `2026.12.21` host needs Node.js `>=24.16.0 <25 || >=26.1.0`. Build from a trusted checkout and review the requested capabilities before installing.

```sh
npm ci
npm run pack:plugin
openclaw plugins install ./persona-skill-2.0.0.tgz --accept-capabilities
openclaw plugins list
```

For a restricted profile such as `coding`, append `persona_lifecycle_status`, `persona_lifecycle_doctor`, `persona_interview_advance`, `persona_commit_initialization` and `persona_rebuild_managed_profile` to the target agent's `tools.alsoAllow`. Keep existing restrictions. Restart the gateway and use a client that can handle plugin approvals. Confirming a preview locks sampling and starts the 5-stage draft. The host asks separately before writing to disk.

1. Send `/persona init --en` or “initialize persona” in your private owner chat (including OpenClaw Dashboard private sessions). Stay in the same session. Ordinary conversation never starts an interview.
2. Check which files will change. Existing targets trigger a rebuild: `SOUL.md` and `persona/PERSONA_PROFILE.md` are rewritten, while `IDENTITY.md`, `USER.md`, and `MEMORY.md` are targetedly patched to preserve external content. Confirm before continuing.
3. Enter your 4-letter MBTI directly, pick gender (Male / Female), review the deterministic partner recommendation with 3 dynamic gender-accurate name suggestions (or refresh, enter a custom English/Chinese name, or override the MBTI), and enter an integer age (`16–99`).
4. Complete the 5-dimension support reception preferences (<= 3 concise options per turn, or reuse your saved 5 preferences on rebuild), verify your preserved `USER.md` fields/Notes, and confirm the natural partner-perspective preview.
5. After dual-layer quality gate preflight, approve the write in OpenClaw. Use `/persona status` to check progress and `/persona doctor` to check the files.

**Preferences apply automatically after managed initialization.** Existing managed profiles with a valid block work on upgrade in eligible private chats (including Dashboard private sessions). No repeat interview, device pairing or extra access to the final model request is required. The standalone `clawhub install persona-skill` provides file guidance only. See [installation options](docs/release-and-install.md).

## Change a response

When you say “I'm feeling low, but I don't know how to talk about it yet,” you may prefer “Take your time. I'm here.” Find the list in the current agent's `USER.md` and choose `reserved`. **Edit the existing line** if a list is already present.

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

The next eligible private turn uses the new value. The other four choices control expression, pacing, emotional intensity and the opening response to a new concern. See [all five fields](docs/protocols/interaction-preferences/v1/README.md#fields) and a [complete block](docs/protocols/interaction-preferences/v1/examples/complete.md).

Your current request takes priority. “Skip reassurance and analyze this” should lead straight to analysis. Editing a preference leaves `MEMORY.md` and the persona revision alone. Set `plugins.entries.persona-plugin.config.enableInteractionPreferences` to `false` to turn off this contribution, then restart the Gateway. [Controls and troubleshooting](docs/release-and-install.md#逐轮接收偏好).

## What changes on disk

| File | Purpose | Initialization or rebuild |
| --- | --- | --- |
| `persona/PERSONA_PROFILE.md` | Stable facts other tools can read | Rewritten |
| `SOUL.md` | Pure-language voice, origin, judgments and boundaries | Rewritten |
| `MEMORY.md` | Relationship state, effective support and patterns to avoid | Targeted patch inside `BEGIN/END` markers; external OpenClaw long-term memory survives |
| `USER.md` | Preferred address, pronouns, timezone and 5-dim preferences | Targeted patch on managed fields & preferences; existing `Notes` survive |
| `IDENTITY.md` | Identity details such as name, age, MBTI and city | Targeted patch on managed fields; `Avatar`, `Appearance` and other external lines survive |

Users supply their primary avatar through the existing Stella-Selfie workflow. Zhuang-Yan never checks avatars or requests image generation. Routine evolution updates the managed record and exported profile. Relocation also updates identity location fields.

Initialization, rebuild, legacy adoption and relocation check one [offline city catalog](assets/cities.md). Use `/persona init --city CN/成都` or specify a subdivision for namesakes, e.g. `US/NE/Hastings`. The catalog omits some real cities. Clarify an ambiguous or missing match before continuing. Her and Stella-Selfie can recheck the exported city ID without sending the location to a geocoder.

## Pair with Her

Zhuang-Yan works independently. When [Her](https://github.com/tower1229/Her) is present, Zhuang-Yan guides interaction while Her supplies timeline facts. A successful initialization or rebuild can seed the first scene. Durable changes such as a move or a new job follow a separate [evolution contract](docs/persona-skill-design.md#长期变化如何生效).

Proactive greetings in Her start disabled. Once enabled, greetings must pass recipient, consent and timing checks. Her reads only expression, closeness and intensity. Preferences never authorize contact. Other applications can independently implement any subset of [Interaction Preferences v1](docs/protocols/interaction-preferences/v1/README.md).

For interviews started by `/persona init`, the updated plugins share an in-process marker for the current run. Her skips scene generation and extraction for interview turns. Other sessions are unaffected. No interview answers are shared. Interview guidance asks the assistant to describe the current step when asked what it is doing and defer photos until the interview ends. Small talk never grants overwrite consent.

## Next steps

- [Select a city, adopt a profile or resume an interrupted interview](docs/release-and-install.md)
- [From interview to behavior and private chat scope](docs/persona-skill-design.md)
- [Compare responses to the same situation](docs/persona-initialization-evaluation.md#37-接收偏好-ab-差异)
- [Maintenance and tests](docs/README.md#维护与验收) · [Repository](https://github.com/tower1229/Zhuang-Yan) · [Issues](https://github.com/tower1229/Zhuang-Yan/issues) · [MIT-0](LICENSE)

> The name comes from Zhuang Yan in *The Three-Body Problem*. What we hope to capture is an everyday kind of understanding, someone who respects your silence and takes your concerns seriously.
