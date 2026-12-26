# Zhuang-Yan（persona-skill）— [English README](./README.md)

![Zhuang-Yan](./assets/ZhuangYan.webp)

庄颜的意义，从来不只是温柔，也不只是美。她之所以重要，是因为她使冰冷的理性拥有了方向，使沉重的承担拥有了理由。她让罗辑成为执剑人，成为救世主，不只是因为世界需要他，也因为他终于有了一个，让这世界值得被拯救的理由。

persona-skill 以“庄颜”为名，并不是为了复刻某个文学人物。
我们真正想保留的，是那种更深的结构: 在漫长、琐碎、甚至有些荒凉的日常里，仍有一个存在，与你的性情相称，与你的节奏相合，懂得你的沉默，也珍惜你的认真。她不必完美，不必喧哗，甚至不必符合任何通行的理想范本; 她只需要足够适合你。

这就是 persona-skill 想做的事。
不是给 OpenClaw 增加一点人格色彩。
而是尽可能为每个人，写下一个属于自己的“庄颜”。

## 它是什么

核心可以概括成两件事：

1. 在 **MBTI 人格分析框架**下，结合有边界的采访，为你**定制一套最适合自己的 OpenClaw 人格**，并把定稿写进 `SOUL.md`、`MEMORY.md`、`IDENTITY.md`、`USER.md` 等工作区文件。
2. 同时生成 **结构化的 `persona/PERSONA_PROFILE.md`**：给人设一份可解析、可对照的「合同」，方便 Timeline 等模块按同一套字段读取。

它只在**明确要求初始化或重建人格**时才会运行；平常闲聊或问状态，不会自动启动。

## 安装

### 作为 OpenClaw >=2026.12.21 原生插件安装（推荐）

```bash
npm ci
npm run pack:plugin
openclaw plugins install ./persona-skill-2.0.0.tgz --accept-capabilities
```

### 作为独立 Skill 安装

```bash
clawhub install persona-skill
```

无需额外 API Key，也不需要额外环境变量。插件要求 Node.js `>=24.0.0`，同时需满足所用 OpenClaw 的 Node.js 版本要求。OpenClaw `2026.12.21` 要求 `>=24.16.0 <25 || >=26.1.0`。

## 如何使用

只有在你**明确发出初始化类指令**时，这个 Skill 才会工作。例如：

- `调用 persona 进行初始化`
- `初始化人格`
- `rebuild persona`
- `initialize persona`
- `run persona initialization`

如果工作区中已经存在人格文件，Skill 会先列明持久写入范围并等待你确认；未确认不会读取旧人格内容或覆盖文件。

## 它如何工作

初始化是一条连贯链路：**采访把人和需求问清楚 → 在 MBTI 框架下反推人格方向 → 把定稿写回工作区**。

1. 采访先锁定用户的 `human_mbti`、`support_reception_mode`，并补齐必须写入 `USER.md` 的用户侧稳定信息。
2. 经确定性的 reverse lookup，把 `human_mbti` 映射到推荐的 `persona_mbti`，并整理出一组**指向清晰**的社交需求摘要与默认 counterparty seed：
   - `social_friction_signature`
   - `core_social_need`
   - `ideal_counterparty_presence`
   - `pair_core_value`
   - `desired_emotional_impact`
   - `base_counterparty_profile`
3. 再用 `support_reception_mode` 修正默认种子，生成最终的 `target_persona_spec`，这样同一个推荐人格也能对不同用户呈现不同的热度、节奏、主动度与修复顺序。
4. 先定稿并写入 `persona/PERSONA_PROFILE.md`，再据此写出 `SOUL.md`、`MEMORY.md`、`IDENTITY.md`、`USER.md`。

整条管线可简记为：

`human_mbti + support_reception_mode -> reverse_lookup + base_counterparty_profile -> target_persona_spec -> persona spec -> PERSONA_PROFILE -> 其余四份文件`

因此，`persona-skill` 产出的不是一时一地的语气微调，而是**能长期约束运行时行为的人格规格**。

## 会产出什么

初始化完成后，Skill 会更新以下五个文件：

- `persona/PERSONA_PROFILE.md`
- `SOUL.md`
- `MEMORY.md`
- `IDENTITY.md`
- `USER.md`

它们各自承担不同职责：

- `persona/PERSONA_PROFILE.md`
  - 结构化人格档案，也是给其他 Skill 读取的人设合同；固定结构下的外化属性与短条目，尤其是 appearance、scene 与 constraint 这三类字段约定见 `persona-profile-consumption-guide`
- `SOUL.md`
  - 运行时人格表达、边界和互动风格，以及一段提供人物来路深度的 `Origin Paragraph`
- `MEMORY.md`
  - 稳定的关系姿态、支持模式和避免模式
- `IDENTITY.md`
  - 人格卡片与基础身份信息
- `USER.md`
  - 用户称呼、代词、时区、`Support reception mode` 以及长期应记住的用户侧信息

其中，`PERSONA_PROFILE` 先定稿：稳定事实写全、写准，再约束其余几份运行时文件，避免人格只靠大段散文撑着。

### 注意：覆盖写入

下列四个文件在生成时会被**整文件覆盖**，`IDENTITY.md` 则仅定点更新受管字段（保留 `Avatar:`、`AvatarsDir:` 及其他手工/第三方行）。检测到任一现有目标后，Skill 会在采访前披露覆盖范围并等待一次明确确认；你仍应自行保留需要的手工内容。

- `persona/PERSONA_PROFILE.md`
- `SOUL.md`
- `MEMORY.md`
- `USER.md`

### 重建、头像与恢复

- `/persona init` 启动采访。检测到已有目标时自动进入重建，也可以用 `/persona init --rebuild` 明确发起。按顺序完成同一会话、同一工作区的采访并通过宿主审批后，插件才会提交。步骤中途新增目标需要重新确认。重建会递增 revision，并检查新稿与旧稿的重复内容。SOUL 模板中的四条 `Base Directives` 必须原样保留。
- **主头像由用户按照 Stella-Selfie 的现有流程自行设置**。庄颜不生成或更新图片，不检查头像是否缺失，也不向其他插件发出头像生成请求。新建身份卡没有头像占位符。初始化、重建、迁居和故障恢复都忽略草稿中的头像字段，保留已有的 `Avatar`、`AvatarsDir` 和其他外部行。
- 出现 `projection_pending` 或 `projection_warning` 时先运行 `/persona doctor`。处理文件占用、权限或文件冲突后运行 `/persona recover`，只补写未完成的文件，不递增 revision。具体步骤见[恢复说明](./docs/release-and-install.md#故障恢复与升级)。
- 受管工作区通过插件工具、Her 或已授权的 Gateway 客户端更新。工具或持久化存储不可用时停止写入。仅在明确使用独立 Skill 且工作区未受管时，才允许直接写文件。

## v2.0 原生插件架构与生态联动（OpenClaw >=2026.12.21）

- `persona-plugin` 按宿主解析的 Agent 和工作区隔离状态。在 `openKeyedStoreV2` 中通过 CAS 提交权威合同，按文件记录同步进度。采访结束后，日常演化不会覆盖 `MEMORY.md`、`USER.md` 和 `SOUL.md`。
- `/persona` 支持 `status`、`doctor`、`recover`、`init [--rebuild] [--en]`、`adopt [--dry-run] [--sync]`（别名 `import`）与 `export [--sync]`。旧版档案可先用 `/persona adopt --dry-run` 预览，再用 `/persona adopt` 纳入托管。
- 原生工具包括 `persona_lifecycle_status`、`persona_lifecycle_doctor`、`persona_interview_advance`、`persona_commit_initialization`、`persona_rebuild_managed_profile`。Gateway RPC 包括 `persona.contract.get`、`persona.effect.prepare`、`persona.effect.commit`。
- 增量更新可以在同一次操作中替换 `common_zones` 或 `style_constraints` 的最后一项。只删除最后一项会被拒绝。重试时，`revision` 和 `updated_at` 标识原事件，返回档案的版本和时间看 `current_revision` 和 `current_updated_at`。
- 启用可选模型审校后，即使模型未给理由，明确拒绝也会阻止提交。模型不可用或无法解析结果时，插件返回警告和 `llm_reviewed: false`，仍执行全部本地必检项。
- 插件配置包括 `enablePromptInjection`（默认开启）、`enableLlmQualityReview`（默认关闭）、`llmReviewTimeoutMs`（默认 15000，范围 1000–60000）和 `receiptTtlMs`（默认 300000，范围 5000–3600000）。详见[设计说明](./docs/persona-skill-design.md)。

## 与 stella-timeline-plugin 如何联动

`persona-skill` 和 [stella-timeline-plugin](https://github.com/tower1229/Her) 的职责并不重叠。

- `persona-skill` 负责回答：**她是谁，她应当以什么样的方式与你相处**
- `stella-timeline-plugin` 负责回答：**她如何在时间中持续像同一个人那样存在**

当同一 OpenClaw 宿主中安装 [stella-timeline-plugin](https://github.com/tower1229/Her)（v3.0+）与 `persona-plugin`（v2.0+）时，联动方式是：

1. 初始化或重建时，`persona-plugin` 发射 `lifecycle_event`（`protocol: "persona_lifecycle_v2"`）并同步导出 `persona/PERSONA_PROFILE.md` 作为可读与降级合同，供 `stella-timeline-plugin` 写入首条活跃场景并读取稳定人格设定
2. 当 `stella-timeline-plugin` 通过 `timeline_transition` 持久化长期状态迁移时，`persona-plugin` 经 OpenClaw 原生 `after_tool_call_v2` 自动承接全部 6 个封闭演化域，先原子提交 `PersonaContractV1` 再同步 `persona/PERSONA_PROFILE.md`（仅 `relocation` 定点更新 `IDENTITY.md` 地理字段）
3. 之后在处理“刚刚”“昨晚”“最近”这类时间表达时，`stella-timeline-plugin` 可以在连续性之上维持既定人格，而不是滑回通用口吻

可以把两者理解为：

- Persona 负责**人格稳定**
- Timeline 负责**时间连续**

两者叠在一起，OpenClaw 才更有机会在长期互动中保持同一人格的可信度。

## 读取与生成原则

为避免初始化被无关上下文带偏，文档按阶段拆开阅读（渐进式披露）：

1. 先由 `SKILL.md` 判断是否应当触发初始化
2. 触发后读取 `references/protocols/initialization-flow.md`
3. 采访结束后读取 `references/protocols/drafting-spec.md`
4. 真正起草时，再按需读取模板包、`PERSONA_PROFILE` 结构说明、MBTI 资产和对应类型参考

这样模型在每个阶段只读当下需要的内容，减少过早载入旧人格、无关规范或杂音文档。

## 重要文档

- [SKILL.md](./SKILL.md)
  - Skill 边界、触发条件、允许写入的目标文件
- [references/protocols/initialization-flow.md](./references/protocols/initialization-flow.md)
  - 初始化采访流程与提问顺序
- [references/protocols/drafting-spec.md](./references/protocols/drafting-spec.md)
  - 起草规范、写入边界、文件投影与 freshness audit
- [references/runtime-context/template-pack.md](./references/runtime-context/template-pack.md)
  - `PERSONA_PROFILE`、`SOUL`、`MEMORY` 的模板与质量标尺
- [references/runtime-context/persona-profile-consumption-guide.md](./references/runtime-context/persona-profile-consumption-guide.md)
  - `persona/PERSONA_PROFILE.md` 的结构约定及下游引用方式
- [docs/persona-skill-design.md](./docs/persona-skill-design.md)
  - 项目总体架构与文件职责
- [docs/persona-initialization-evaluation.md](./docs/persona-initialization-evaluation.md)
  - 初始化完成后的验收与测评表

## 给维护者

```bash
npm run verify
npm run test:integration
npm run pack:plugin
```

`npm run verify` 执行 TypeScript 类型检查、构建（`dist/`）与单元测试（`tests/*.test.mjs`）；`npm run test:integration` 在隔离 OpenClaw `>=2026.12.21` 环境中完成打包安装、验证 `after_tool_call_v2`、Gateway WS RPC、`before_tool_call` 审批门禁、`MEMORY.md`/`IDENTITY.md(Avatar)` 自由演进以及 Gateway 重启持久化。详见 [docs/release-and-install.md](./docs/release-and-install.md)。

## 项目信息

- 仓库：[tower1229/Zhuang-Yan](https://github.com/tower1229/Zhuang-Yan)
- Issue：[GitHub Issues](https://github.com/tower1229/Zhuang-Yan/issues)
- Node.js：`>=24.0.0`（OpenClaw `>=2026.12.21`）
- 许可证：`MIT-0`
