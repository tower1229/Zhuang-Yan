# Zhuang-Yan · Persona interviews for OpenClaw

[简体中文](README_ZH.md) · [Installation and recovery](docs/release-and-install.md) · [Documentation](docs/README.md)

<img src="assets/icon.png" alt="Zhuang-Yan" width="80" height="80" align="right">

Create a character with a history, a voice and a way of making decisions. OpenClaw loads the resulting workspace files in a new conversation. Your own name, preferences and notes stay separate from the character's creative brief.

## Start a private interview

Build from a reviewed checkout using OpenClaw `>=2026.12.21` and a compatible Node.js version.

```sh
npm ci --ignore-scripts
npm run pack:plugin
openclaw plugins install ./persona-skill-4.0.5.tgz --accept-capabilities
```

Ask for a persona in your private WebChat, or start with `/persona init --en`. Add `--city CN/Wuxi` to choose a city. Ask for a rebuild or use `--rebuild` to replace a managed persona.

1. Give your own MBTI, then choose the character's gender, personality type, name, age and five response preferences. You can give several answers together and leave personal details blank.
2. Finishing the interview produces a draft for review. Inspect the character, ask for a comparison, or describe your edits. A rebuild leaves the existing persona active until you adopt its replacement. Ask for a specific line from the draft, such as what the character would say when disagreeing. Looking it up does not generate a new draft. If the host cannot verify draft delivery, the plugin keeps your answers without requesting generation.
3. Tell the agent to use the version you just saw. Check `/persona status` and start a fresh conversation. If synchronization was interrupted, use `/persona recover`.

Generation and quality review normally take one request each. A creative round allows up to four model requests including repairs and review retries. Charges may apply. The plugin sends character material to those calls. The main conversation and separate host requests can include interview history. Existing history, memories and life events can still influence future conversations.

The bundled Skill guides the interview. Standard `coding` and `full` profiles work independently of other plugins and require no additional tool grants. Explicit host restrictions remain in effect.

## What changes

| File | After adopting a draft |
| --- | --- |
| `persona/PERSONA_PROFILE.md` | Exports stable facts. Imports ignore standalone and trailing HTML comments. Maximum 1 MiB |
| `SOUL.md` | Replaces the character's story, voice, principles and boundaries |
| `IDENTITY.md` | Updates 11 managed fields and preserves all other lines. Supply your own avatar and references |
| `USER.md` | Changes only selected fields and explicitly added notes |

New operations leave `MEMORY.md` untouched. [Legacy recovery](docs/release-and-install.md#故障恢复与升级) covers already approved operations from an earlier version. The agent can record settled personal decisions directly in PROFILE. Relocations also update the location fields on the identity card.

## Adjust responses

Edit one existing entry in the current Agent's `USER.md`. Keep one list.

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

Once a managed persona is synchronized, eligible private turns can use the preferences when permitted by the host. The current request takes precedence. The `proactive` value never authorizes outbound contact. See the [v1 fields and portable examples](docs/protocols/interaction-preferences/v1/README.md).

[Development checks](docs/release-and-install.md#维护者检查) · [License](LICENSE)
