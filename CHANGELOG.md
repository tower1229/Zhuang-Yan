# Changelog

## [4.0.5] - Unreleased

- Accept Windows short workspace paths when the directory and its ancestors match their expanded file identities. Reject linked parents and unrelated directories.
- Let the current owner ask for exact lines from a pending character. The interview tool reads character material on demand and leaves private file previews, owner answers and adoption state separate.
- Label first-time and rebuild comparisons explicitly. Use the same review status in the draft and the file comparison.

## [4.0.4] - Local validation

- Resume an incomplete interview at the earliest unanswered question after an edit. Keep an explicit choice about optional personal details when the last preference is reused or cleared.
- Validate incoming preferences before saving them. Combine early answers by dimension and keep the latest explicit value for each one.

## [4.0.3] - Local validation

- Use the same interview fields for initial choices and targeted revisions. Keep creative traits in `character_details` and reserve `regenerate` for a fresh rendering of unchanged choices.
- Validate the selected occupation before review, presentation and adoption. A repair retains the previous candidate and the updated choices. Never substitute a different occupation when publishing.

## [4.0.2] - Local validation

- Accept language metadata on single interview answers and ignore empty optional fields without skipping the personal details question. Report an invalid step or answer separately from a stale request.

## [4.0.1] - Local validation

- Present each review item separately and label voice examples with the same cues as the final SOUL document. Preserve the wording and punctuation of each example.
- Keep completed interview answers when the host cannot verify a displayed draft. Skip generation in this case and keep existing previews readable.

## [4.0.0] - Local validation

- Collect several answers together while retaining the original MBTI and preference interview. Show the draft automatically. Adopt only a version already presented in the original private conversation.
- Resume an unavailable quality review on the retained candidate, preserve independent USER preferences and publish PROFILE after prerequisite writes.
- Record lasting decisions with `persona_apply_change` and an observed revision. Retire approval commands and proposal tickets. See the [upgrade guide](docs/release-and-install.md).

## [3.0.6]

- Paginate long WebChat replies by UTF-16 length, leaving room for notices, actionable page links and owner commands. Keep surrogate pairs intact and show the same input boundaries on preview and subsequent pages.

## [3.0.5] - Unreleased

- Carry the selected interview language into generation and approval replies. Ask the agent to report the outcome without narrating tool calls or repeating internal IDs. The one-time approval and the separate save, sync and host status checks are unchanged.

## [3.0.4] - Unreleased

- Ignore commented profile sections and inline notes before parsing. Reject ambiguous comment boundaries and duplicate fields across bullet and fenced YAML declarations.
- Keep malformed source text out of parser diagnostics. Document the 1 MiB per-file limit for the shared profile and identity files.

## [3.0.3] - Unreleased

- Check the effective tool profile and its `alsoAllow` entries before paid generation. Keep preview-only generation and reuse reviewed candidates when the required commit tool becomes available.

## [3.0.2] - Unreleased

- Explain interview visibility to the host and the scope of the creative request budget before users provide personal details.
- Check that the three generated identity fields are writable and have space for their minimum values before generation.
- Retain the newest complete list entries when a current-facts projection reaches its budget.

## [3.0.1] - Unreleased

- Check actual identity and USER merges before paid generation. Keep completed candidates when timeouts change.
- Offer a private review of unfinished v2 files when the old approval cannot be verified. Preserve existing MEMORY and USER on this route.
- Derive lasting prompt details from the current profile, with city-scoped housing.
- Replace language-based interception with owner commands, a scoped interview and independent creative and file approvals.
- Render four workspace targets locally. Preserve unowned fields and leave ordinary memory and images alone.
- Limit generation and review to a combined four calls. Add bilingual creative material, short-lived previews and explicit degraded-review warnings.
- Keep retained v2 records and approved recovery work. Stage exact, recoverable projections and require approval for durable changes.
- Remove automatic cross-plugin callbacks, full-file tool inputs and direct RPC writes. The bundled Skill guides the installed plugin.

### Historical 2.1 development notes superseded by 3.0

- Hardened deterministic draft validation (`profile_validation.ts`, `quality_gate.ts`), Step 8 drafting directives, and optional utility-model review to reject time-of-day-locked `base_environment` cues, `"A或B"` / bare summer-only `default_home_style` drafts, raw `support_reception_mode` leakage in `Constraint Rules`, and `USER.md` scalar/preference duplication in `MEMORY.md` `## 4. Stable Shared Context`; also normalized legacy `Area/City (GMT+8)` user timezones to bare IANA identifiers during interview seeding and Step 7 updates.
- Signal active interview runs to co-installed scene plugins, including interviews started by `/persona init`. The in-process signal contains only the run ID and is cleared at turn end.
- Keep replies about current activity focused on the interview step and defer photos during the interview.

- **Semantic direct-input interview (replacing choice-only menus)**: Removed `choices.json` and >5-option menus. Step 1 takes a direct 4-letter MBTI code; Step 2 offers 2-option gender (`Male` / `Female`); Step 3/4 combines deterministic partner MBTI recommendation with 3 dynamically generated, strictly gender-accurate English names (excluding previous/rejected names, supporting refresh, custom English/Chinese names, and direct MBTI override); Step 5 takes a direct integer age (`16–99`); Step 6 elicits all 5 `support_reception_mode` dimensions with <= 3 options per turn and 1-click reuse on rebuild; Step 7 shows preserved `USER.md` fields/Notes, explicitly asks about `pronouns`, and adds 1 optional open Notes question; Step 8 renders a natural partner-perspective preview with step-jump edits and commits `{ profile, projections }` via `preflight` + host approval.
- **Full 5-stage persona crafting methodology**: Restored and modernized `name_resonance_profile` (English/Chinese cultural connotations), age -> `life_stage` cascading (`<= 22` campus/student default), 6 `Origin Arc` archetypes (`顺生型` / `自由试错型` / `早熟承担型` / `安静成形型` / `失落转译型` / `被偏爱型`) with `Origin Arc Card -> 3–5 sentence Origin Paragraph` compression (no forced tragedy/cost template), and `execution_trigger_protocol` -> `MEMORY.md` (3–4 concrete support actions + 2 avoided patterns).
- **Targeted patching for `IDENTITY.md`, `USER.md`, and `MEMORY.md`**: Initialization and rebuild rewrite `SOUL.md` and `persona/PERSONA_PROFILE.md`, while targetedly patching `IDENTITY.md` (preserving `Avatar`/`Appearance`), `USER.md` (preserving existing `Notes`), and `MEMORY.md` (updating only `<!-- PERSONA-SKILL:MEMORY:BEGIN/END -->` to preserve external OpenClaw long-term memory).
- **Pure-language `SOUL.md` & upgraded dual-layer quality gate**: Enforced active `interview_language` across the entire `SOUL.md` including `## Base Directives` (blocking English template boilerplate in Chinese `SOUL.md`), removed `_..._` full-paragraph italics around the Origin Paragraph, and strengthened local checks (`life_stage` substance, >= 3 time-of-day rhythm biases, >= 6-char `Constraint Rules`, `MEMORY.md` support/avoided item counts) alongside optional utility-model review.
- **OpenClaw Dashboard private-chat support**: Extended private-turn scope checks to recognize `agent:<id>:dashboard:<uuid>` sessions for automatic interaction-preference injection.
- **Provider-compatible commit schema, self-contained Step 8 contract, and stream-token hardening**: Replaced dotted projection keys (`"SOUL.md"`, `"MEMORY.md"`, `"IDENTITY.md"`, `"USER.md"`) with identifier-safe keys (`soul`, `memory`, `identity`, `user`) across `persona_interview_advance` preflight and commit/rebuild tools so model providers that split dotted keys cannot corrupt tool payloads; embedded the full `PERSONA_PROFILE` schema, motif placement, canonical language guidance, and banned-label rules in Step 8 `drafting.profile_contract`; normalized equivalent language aliases (`zh-CN` ↔ `中文`, `en-US` ↔ `English`) in `draft_consistency.ts`; added leaked control-token rejection (`<ctrlN>`, `<|...|>` ) in quality gate and `user_facts`; supported partial `saved_preferences` reuse in Step 6; added direct-call rules to suppress pre-tool narration bubbles; and added `npm run sync:local-openclaw` for verified local `--force` plugin upgrades.

All notable repository-level changes to this project are documented in this file.

## [2.0.0] - 2026-12-26

**2.0.0 发布候选** · 适用 OpenClaw `>=2026.12.21`。从独立 Skill 升级的用户先阅读[安装、接管和恢复](docs/release-and-install.md)。已受管的用户直接更新插件，保留原 Agent 和工作区。无需重做问卷。

### 本次更新

- Verify city, country, subdivision and timezone at sampling, draft review, legacy adoption and relocation. Existing v1 patch digests remain unchanged.
- Export stable city IDs for Her and Stella-Selfie. Keep a previous home's environment associated with its original city until an environment update.

- 发布包附带变更记录。限定测试宿主的解析器、路径匹配和 npm 版本，增加加载验证。插件继续使用宿主 SDK，无新增运行时依赖。
- 重排[文档入口](docs/README.md)、安装、访谈与行为测评。补齐[中文接入指南](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)、独立示例、文件摘要和离线互通检查。
- 支持 [Interaction Preferences v1](./docs/protocols/interaction-preferences/v1/README.md)。初始化与重建逐项核对五个答案，起草、可选审校和受管私聊复用同一组动作规则。手改 USER 后下次合格私聊生效，保留现有人物、审批与恢复流程。
- 初始化完成后，庄颜自动为本人私聊应用五项接收偏好。已有受管档案直接生效，无需额外授权。新增默认开启的 `enableInteractionPreferences`，可单独停用逐轮偏好。兼容已授予最终请求权限的环境和专用设备限制。保留宿主权限、身份核验、建档审批与问候授权边界。
- 增加动机、代价、决策、冲突与表达方式的约束抽样和三次历史去重。将用户接收偏好与人物本性分开，移除预设授权要求。
- 新增 `--region`、`--global` 和重名地区选择。默认优先采用已确认的用户时区。Step 8 的 `drafting` 从长字符串改为结构化对象，类型长文可按需分页加载。
- 预检分章节反馈重复片段，提示相似的支持顺序和保留的外观字段。旧档案保持原样。
- 使用离线城市库和程序化加权抽样。在同一工作区和 Agent 下避开最近三次提交的人格素材。用户可通过 /persona init --city CN/成都 指定城市。
- 要求独立的人物来历和原创 SOUL 正文，预检核对抽样事实、档案版本与用户信息边界。
- Step 8 同轮返回起草合同，插件直接分页提供内置资料。新增只读草稿预检，在人工审批前自动拦截不合格草稿，审批后复验。
- 记录审批取消、拒绝与超时，拦截并发重复申请。新增 `/persona resume`，旧版未绑定采访可保留回答并重新确认覆盖范围。

### 2.0.0 原生插件基础（2026-12-26）

- **OpenClaw >=2026.12.21 原生插件彻底重构（Node >=24，原生兼容 Windows / Linux / WSL）**：使用 `definePluginEntry`（`openclaw/plugin-sdk/core`）构建 `persona-plugin` v2.0，零第三方运行时依赖，移除全部 v1.x 磁盘邮箱、250ms 轮询、POSIX 权限假设与历史同步/发布脚本。
- 预提交、回执提交和工具钩子统一检查补丁结果，防止清空必填列表。可选审校明确拒绝时阻止提交，无法判读时给出降级警告。
- 重试保留原事件版本，新增 `current_revision`、`current_updated_at` 指明当前档案版本，无需迁移既有存储。文件占用重试改为异步等待。
- 旧回执提交前重验字段，拒绝可能插入额外 Markdown 行的值。代码块内的作息配置与普通列表使用相同校验，导出时保留含方括号的单项列表原文。替换文件与清理临时稿同时失败时，报告残留文件名。
- 通过 `openKeyedStoreV2` 保存分版本快照、权威合同和逐文件写入进度。存储不可用时停止写入。新增 `/persona recover` 补全中断的同步。演化事件移出最近 200 项前先持久化归档，旧版本删掉的事件 ID 无法恢复。
- Agent 工作区优先由宿主解析。受管 Skill 只通过插件或授权的 Gateway 流程写入。采访按顺序推进并绑定工作区，提交时核对 PROFILE、IDENTITY、USER 与采访事实。重建保留 SOUL 固定指令，检查自定义正文是否重复。
- **开放式工作区文件策略**：彻底移除五文件全量 SHA-256 锁死。`MEMORY.md` / `USER.md` 初始化写 seed 后完全解绑，`SOUL.md` 不因微调阻断演化，`IDENTITY.md` 仅定点更新受管字段并保留用户的 `Avatar:` / `AvatarsDir:`（重建时不携带旧 `Creature` / `Vibe` / `Emoji`）。
- **同宿主双插件自动演化与 Gateway WS RPC**：注册 OpenClaw 原生 `after_tool_call`（`matcher: ["timeline_transition"]`、`protocol: "after_tool_call_v2"`）以单次 CAS 自动承接 Her v3.0 演化并同步导出 `persona/PERSONA_PROFILE.md`（仅 `relocation` 定点更新 `IDENTITY.md` 地理字段，绝不触碰 `Avatar:` 与 `MEMORY.md`）；保留 `persona.contract.get`、`persona.effect.prepare`（已提交事件直接返回 `already_committed`，零孤立 receipt）、`persona.effect.commit` 供外部 CLI / Control UI / 运维调用。
- `/persona` 支持 `status`、`doctor`、`recover`、`init [--rebuild] [--en]`、`adopt [--dry-run] [--sync]`（别名 `import`）和 `export [--sync]`。使用 `registerSessionExtension`、`warmupCache()` 与 `before_prompt_build` 分步注入采访指令和演化增量，保留 `before_tool_call` critical 审批、五文件质量门禁与可选模型审校。
- **同宿主双插件 6 域封闭演化与冷启动契约（C-1 Frozen Contract）**：扩展封闭演化 Patch 至全部 6 域（新增 `appearance_style_shift`、`living_environment_change`、`durable_habit_change`，并扩展 `RHYTHM_ACTIVITY_KEYS` 支持 `exercise`/`errands`），严格 `additionalProperties: false` 与字节级一致规范化/哈希；`PERSONA_PROFILE.md` 稳定往返导出全部 `rich` 字段与 `closeness_preference`；`persona_commit_initialization` / `persona_rebuild_managed_profile` 发射 `persona_lifecycle_v2` 冷启动事件（移除 `avatar_missing` 与 `avatar_prompt_seed`，主头像由用户按 Stella-Selfie 现有流程设置）；新增 `/persona adopt [--dry-run] [--sync]`（别名 `/persona import`）实现旧版 `1.2.0` 人设一次性无损受管化。
- **重建验证与文档体系**：补充 v2.0 的单元测试与真实 OpenClaw `2026.12.21` 隔离集成测试（含 `npm pack` → `openclaw plugins install --accept-capabilities` → `after_tool_call_v2` → Gateway WS RPC → 进程重启持久化）。

## [1.2.3] - 2026-10-19

- 复核修复 WSL 原始仓库与安装目录重叠时可能误删仓库的问题：检查双向祖先关系和文件系统身份，防止大小写或链接别名漏判，目标为 Git checkout 时拒绝替换。
- WSL 改为先同步到隐藏暂存目录，再备份并切换安装，避免原位 `rsync --delete` 在传输失败后破坏旧文件；切换失败尝试回滚，恢复失败或移动结果不确定时保留恢复目录。
- 运行包补充 `scripts/package.json` 的 CommonJS 边界，确保 ESM 工作区中的 MBTI lookup 可执行，并增加递归文档引用、路径重叠和失败保留测试。
- 保留 Windows 到默认 WSL 发行版的同步，改用 `wsl.exe --exec` 与独立参数执行路径转换、目录创建和 rsync，消除路径拼接进 shell 命令的注入风险。
- 发布、本地同步和 smoke 安装统一使用显式运行文件白名单，排除维护工具与未知文件；本地同步会清理旧安装中的维护脚本。
- `.clawhubignore` 由同一白名单生成并由测试校验；发布先暂存运行包，新增不调用 ClawHub 的本地 `--dry-run`，Windows 发布调用也移除 shell 拼接。
- 增加特殊路径、跨进程参数传递、旧文件清理、运行包可执行性、失败清理和安装保留测试。

## [1.2.2] - 2026-06-27

- **ClawHub 发布边界收紧**：发布包排除 `AGENTS.md`、`.codex/`、smoke、sync、release 与测试辅助脚本，只保留运行时需要的 `scripts/mbti-lookup.js`。
- **覆盖写入确认**：检测到现有人格目标文件时，初始化会先披露整文件重写与定点 patch 范围，获得用户明确确认后才进入采访和写入。
- **增量触发加固**：`更新 PERSONA_PROFILE` 只接受用户当前消息中的精确前缀与同消息 JSON，不再从引用内容、历史上下文或模糊的下游指令触发持久更新。
- **行为与语言边界**：移除模板中的 blanket authorization，限制主动支持只发生在用户授权的当前对话内；所有 MBTI 资料明确为概念元数据，用户可见输出始终服从 `interview_language`。

## [1.2.1] - 2026-04-02

- **初始化验收门禁加严 (Post-init Quality Gate)**：在 `SKILL.md` 中明确规定，初始化完成后若五份目标文件未通过结构检查与 freshness audit，则不得结束当前轮，必须回炉重写，而不是带着失败产物落盘。
- **SOUL / MEMORY 分层校验增强**：升级 `smoke-persona-openclaw.mjs` 与对应测试，新增对 `SOUL.md` 二人称操作说明、用户姓名 / MBTI / 技术画像泄漏、以及 `MEMORY.md` 抄写完整用户画像或 MBTI 推导包的拦截，避免 persona 层重新退化成“针对当前用户的说明书”。
- **IDENTITY 旧格式清理 (Legacy Identity Cleanup)**：更新 `identity-card.mjs`，在定点 patch 时主动移除 legacy heading、`Home City`、`AvatarsDir` 等旧托管残留，进一步收紧 `IDENTITY.md` 到当前 12 行卡片合同。
- **Continuity 边界统一**：同步调整 `SOUL.template.md` 与消费指南，将 continuity anchors 明确到 `USER.md`、`MEMORY.md`、`IDENTITY.md`、`persona/PERSONA_PROFILE.md`，并补充 persona / user 分层说明，禁止把用户 MBTI、职业栈与配对推导结论反写进 `PERSONA_PROFILE.md`。

## [1.1.1] - 2026-04-01

- **支持自定义世界律动 (World Rhythm Constraints)**：在 `PERSONA_PROFILE.md` 中引入 `world_rhythm_constraints` 字段。支持定义非标准作息（如熬夜型、极早起型）的睡眠与活动窗口，供 Timeline 插件在执行合理性校验时优先读取。
- **完善规范文档 (Spec Integrity)**：对 `drafting-spec.md` 和 `template-pack.md` 执行了全量恢复与校准。找回了被误删的 `SOUL.md` 合同要点、外观逻辑、约束格式等核心准则。
- **更新消费指南 (Consumption Guide)**：在 `persona-profile-consumption-guide.md` 中明确了律动约束的语义定义与解析建议，确保多 Skill 联动时的行为一致性。
- **Timeline 联动增强**：配合 `Her` 插件实现了 Path 2 (状态切换) 路由优先级提升，解决了活跃上下文阻塞跳转的问题。同时为 Stella 人格添加了具体的律动约束示例。

## [1.1.0] - 2026-03-31

- **通用增量更新入口 (General Incremental Update)**：新增 `更新 PERSONA_PROFILE` 触发关键词。支持模型在不启动初始化采访的情况下，对 `IDENTITY.md` 和 `PERSONA_PROFILE.md` 进行定点增量修改（例如由 Timeline 驱动的地点/状态迁移同步）。
- **任务决策树 (Task Dispatcher)**：重构 `SKILL.md`，在入口处引入显式的“全量重建”与“增量维护”双分支判断。通过优化 YAML 描述，提升了模型在大任务并存时的路由准确度。
- **新增 `persona-update.md` 协议**：定义了增量更新的原子性改写（Incremental Patching）规范，确保底色气质稳定性并禁止触及不可变硬属性。
- **双向联动基础设施**：完成与外部 Skill（如 Timeline 2.6.0+）的跨技能联动对接，支持通过 JSON 处理异构指令同步。

## [0.3.2] - 2026-03-29

- Pushed MBTI labels fully backstage in runtime guidance so persona replies default to first-person, lived answers instead of type-code explanations.
- Added runtime smoke probes plus automated checks that catch detached MBTI label-speak on preference and conflict questions.
- Hardened the smoke runner with a writable temp-dir fallback and clearer `openclaw` executable guidance for local verification.

## [0.3.1] - 2026-03-29

- Clarified the SOUL continuity boundary so runtime agents can fall back from `IDENTITY.md` to `persona/PERSONA_PROFILE.md` for richer stable persona facts.
- Expanded `IDENTITY.md` basic-info projection to include `City`, `Home Country`, and `Home Timezone`.
- Tightened release metadata by versioning the default publish changelog and documenting this release in the repository changelog.

## [0.1.0] - 2026-03-24

- Established the publishable `persona-skill` repository layout.
- Added cross-platform test discovery and a guarded ClawHub release script.
- Documented ClawHub publishing checks, repository metadata, and local workflows.
