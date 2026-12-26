# Zhuang-Yan (`persona-plugin`) v2.0 架构设计

> 面向宿主：OpenClaw `>=2026.12.21`，Node.js `>=24.0.0`（原生兼容 Windows NTFS 与 Linux/WSL）。
> 生态定位：与 `stella-timeline-plugin`（Her v3.0，动态时间线）和 `Stella-Selfie`（v2.1，视觉呈现）共同组成完整 Stella 体验；Zhuang-Yan 唯一负责静态稳定人格的初始化、重建、结构化合同托管与受控演化。

---

## 1. 核心设计原则

1. **单一权威状态源**：使用 OpenClaw 原生 `api.runtime.state.openKeyedStoreV2({ namespace: 'persona-lifecycle-v2', retention: 'retained' })` + `observe / compareAndApply` CAS 存储权威 `PersonaContractV1`、`revision`、已提交事件与短期一次性 receipt。
2. **持久化与恢复**
   - `persona:<scope>` 按规范化工作区路径与 Agent ID 隔离，保存合同、最近 200 个事件、最多 32 个未过期 receipt 和同步进度。工作区优先使用宿主上下文或 Agent 解析器。RPC 与工具结果携带的路径只用于核对。
   - `snapshot:<scope>:<uuid>` 存放 PROFILE、SOUL、MEMORY 草稿。先成功写入新快照，再通过 CAS 发布指针，提交失败保留旧基线。读取兼容旧的 `snapshot:<scope>`。
   - 初始化或重建提交时一并保存待写文件、受管身份字段、临时 USER 草稿和写入前的内容摘要。IDENTITY 只计算受管字段摘要。每个文件成功后单独记录进度，写完 USER 清除其草稿，全部完成后移除待写计划。失败可用原批准稿或 `/persona recover` 继续。计划未完成时拒绝新演化。
   - 旧事件移出主记录前先写入 `event:<hash(scope, event_id)>`。已提交的事件 ID 和摘要用于判重。归档失败则停止提交，不丢弃判重记录。宿主存储出错时禁止回退到内存，内存实现仅用于测试。
3. **串行写入** 同一插件实例通过 `PersonaLifecycleService` 的工作区队列协调提交和文件写入。CAS 只保证权威记录原子更新。文件单独替换，演化重试按最新合同补齐未完成的 PROFILE 和迁居地理字段。
4. **开放式工作区文件策略（无五文件 SHA-256 锁死）**：
   - `persona/PERSONA_PROFILE.md`：权威 `PersonaContractV1` 的人类可读与下游降级快照，由插件原子同步导出。
   - `MEMORY.md` / `USER.md`：仅初始化/重建时写入初始种子（seed），之后彻底解绑，允许 OpenClaw 运行时与用户自由演进。
   - `SOUL.md`：初始化/重建时基于 `SOUL.template.md` 写入；演化后的稳定事实增量通过 `before_prompt_build` 轻量注入 `[PERSONA_STABLE_UPDATES revision=<N>]`，不因手工微调文案而阻断系统。
   - `IDENTITY.md` 只更新 `Name / Creature / Vibe / Emoji / Age / Gender / City / Home Country / Home Timezone / Language / MBTI`。新卡片省略头像字段，重建仅采用新稿中的受管字段，保留现有头像行及其他外部内容。
5. **Windows 原生兼容**：通过 `path.resolve` 与实际路径规范化生成作用域键，仅在 Windows 上转小写，原子写文件采用临时文件 + `renameSync`（针对 Windows NTFS 的 `EPERM / EBUSY / EACCES` 内置短退避重试），零 POSIX-only 假定。

---

## 2. 模块组织

```text
index.ts                              # definePluginEntry 入口（仅导出 personaPluginEntry / default）
openclaw.plugin.json                  # OpenClaw >=2026.12.21 插件清单与严格 configSchema
src/
├── plugin_metadata.ts                # 插件 ID、版本、namespace、封闭演化域常量与配置解析
├── types/persona_contract.ts         # PersonaContractV1 / StoredPersonaRecordV2 / InterviewSessionState 类型定义
├── lib/guards.ts                     # 通用类型守卫与 JSON 提取工具
├── contracts/
│   ├── capabilities.ts               # 命令、工具与 RPC 共用的协议能力
│   ├── support_reception.ts          # 支持偏好字段、采访顺序、合法值与派生类型
│   ├── patch_validator.ts            # 补丁字段规则、规范化、v1 digest 与兼容导出
│   ├── apply_patch.ts                # 对合同副本应用补丁，校验结果
│   ├── contract_rules.ts             # 初始化与演化共用的必填列表规则
│   └── rhythm.ts                     # 时间窗口校验与规范化
├── storage/
│   ├── keyed_store_adapter.ts        # 宿主存储适配、内存 CAS 实现与跨平台路径规范化
│   ├── lifecycle_records.ts          # v2 记录类型、按键串行 CAS 与冲突重试
│   ├── profile_snapshots.ts          # 旧快照读取、分版本暂存、指针提交与清理
│   ├── effect_mutations.ts           # 回执、事件校验和版本更新
│   ├── effect_history.ts             # 最近事件与持久化归档
│   ├── projection_recovery.ts        # 逐文件检查点与待同步迁居字段
│   └── persona_state_store.ts        # 对外保留统一的状态读写接口
├── profile/
│   ├── profile_markdown.ts           # 兼容原有导入路径
│   ├── profile_parser.ts             # Markdown 结构与节奏块解析
│   ├── profile_contract.ts           # 结构化章节转 PersonaContractV1
│   ├── profile_renderer.ts           # 合同导出为 Markdown
│   ├── identity_card.ts              # IDENTITY.md 受管字段定点更新
│   └── workspace_files.ts            # 工作区读写、同步计划、单文件原子替换
├── quality/
│   ├── draft_consistency.ts          # 核对采访与文件事实，返回补全后的合同
│   ├── profile_validation.ts         # 共用档案结构检查，区分新稿和旧档案导入要求
│   ├── model_review.ts               # 可选模型审校与响应判定
│   └── quality_gate.ts               # 五文件质量门禁与重建重复度检查
├── interview/
│   ├── mbti_lookup.ts                # MBTI reverse lookup 与索引缓存
│   ├── interview_prompts.ts          # Step 0-8 分步提示词、USER.md 缺口检查、触发词检测与演化增量注入
│   └── interview_state.ts            # 基于 openKeyedStoreV2 的阶段化采访状态机与重启缓存预热
├── rpc/gateway_methods.ts            # Gateway WS RPC（persona.contract.get / effect.prepare / effect.commit）
├── tools/persona_tools.ts            # 5 个受管工具（status / doctor / interview_advance / commit / rebuild）
├── commands/persona_command.ts       # 零 LLM /persona 命令（status / doctor / recover / init / adopt(import) / export [--sync]）
└── runtime/
    ├── workspace_resolver.ts         # 宿主 workspaceDir / agentId 解析
    ├── persona_doctor.ts             # 工具和命令共享的工作区诊断
    ├── workspace_projection.ts       # 逐文件同步、锁占用时异步重试与恢复
    ├── persona_lifecycle_service.ts  # 存储 + 磁盘投影统一串行协调器
    ├── after_tool_call_effect.ts     # Her timeline_transition 的 after_tool_call_v2 监听处理器
    └── register_persona_plugin.ts    # 插件总装配（RPC、SessionExtension、Command、Hooks、Tools）
```

新增演化字段时，同步维护 `PersonaPatchV1`、`PATCH_FIELDS` 和补丁应用逻辑。字段规则由类型检查约束。跨字段或列表约束按补丁生效后的合同判断。命令、工具、RPC 和钩子各自适配宿主输入，业务规则在共享模块中维护。

核心领域资产保留在仓库根部并随插件打包分发。
- `assets/mbti/mbti-index.json` 与 `references/mbti/*.md`（16 型人格资料）
- `references/protocols/{initialization-flow,drafting-spec,persona-update}.md`
- `references/runtime-context/{SOUL.template,template-pack,persona-profile-consumption-guide}.md`
- `scripts/mbti-lookup.js`（兼容独立 Skill 调用）

---

## 3. 封闭演化边界与双插件联动

### 3.1 封闭演化域（`PersonaPatchV1`）

仅允许以下 6 类长期稳定事实演化（严格 `additionalProperties: false`），禁止通过增量 patch 修改 MBTI 或改写核心人格底色：
- `relocation`：`city`、`country?`、`timezone?`（同步刷新 `persona/PERSONA_PROFILE.md` 与 `IDENTITY.md` 的 `City / Home Country / Home Timezone`）
- `career_change`：`occupation_style`（仅同步刷新 `persona/PERSONA_PROFILE.md`）
- `durable_rhythm_change`：`windows`（仅限 8 类活动时间窗 `RHYTHM_ACTIVITY_KEYS`：`sleep`、`breakfast`、`lunch`、`dinner`、`work_or_study`、`exercise`、`errands`、`nightlife`，每项 1–3 个 `HH:MM` 区间且 `start !== end`；仅同步刷新 `persona/PERSONA_PROFILE.md`）
- `appearance_style_shift`：`default_home_style?`、`default_outing_style?`、`default_exercise_style?`、`aesthetic_bias?`、`style_constraints_add?`、`style_constraints_remove?`（至少提供一项非空字段；仅同步刷新 `persona/PERSONA_PROFILE.md`）
- `living_environment_change`：`base_environment?`、`common_zones_add?`、`common_zones_remove?`、`plausible_locations_add?`（至少提供一项非空字段；仅同步刷新 `persona/PERSONA_PROFILE.md`）
- `durable_habit_change`：`long_term_habits_add?`、`long_term_habits_remove?`、`durable_commitments_add?`、`important_non_temporal_facts_add?`、`plausible_activities_add?`（至少提供一项非空字段；仅同步刷新 `persona/PERSONA_PROFILE.md`）

上述全部 6 个演化域均绝不触碰 `IDENTITY.md` 的 `Avatar:` / `AvatarsDir:`，亦不触碰 `MEMORY.md`、`USER.md` 或 `SOUL.md`。

### 3.2 Her v3.0 × Zhuang-Yan v2.0 自动联动（`after_tool_call_v2` 与 `persona_lifecycle_v2`）

OpenClaw `2026.12.21` 限制 `api.runtime.gateway.request` 仅对内置或官方可信插件开放。因此双插件同宿主联动采用 OpenClaw 原生 `after_tool_call` Typed Hook 与工具返回事件：

1. **演化闭环（`after_tool_call_v2`）**：
   - Zhuang-Yan 注册 `api.on("after_tool_call", ..., { matcher: ["timeline_transition"] })`。
   - Her 的 `timeline_transition` 工具在持久化时间线变更后，在工具结果的 `details`（以及 `content[0].text` JSON）中返回 `transition.persona_effect`（`protocol: "after_tool_call_v2"`、`transition_event_id`、`patch`、`patch_digest`、`workspace_dir`、`agent_id`）。
   - Zhuang-Yan 监听器执行严格校验（忽略 `event.error`、校验 `validatePersonaPatchV1` 与 `patch_digest`、非受管工作区静默跳过），随后通过 `PersonaLifecycleService.applyDirectEffectAndSync` **单次 CAS 原子提交**（不生成孤立 receipt）并同步导出 `persona/PERSONA_PROFILE.md`（仅 `relocation` 定点更新 `IDENTITY.md` 地理字段）。
   - 失败仅记录 `warn` 日志，绝不抛异常阻断主对话轮次；同一 `transition_event_id` 重复触发严格幂等。
2. **冷启动事件（`persona_lifecycle_v2`）**：
   - `persona_commit_initialization` 与 `persona_rebuild_managed_profile` 落盘成功后，在 `content[0].text` 与 `details` 中同步返回 `lifecycle_event`（`protocol: "persona_lifecycle_v2"`、`action: "initialized" | "rebuilt"`、`revision`、`workspace_dir`、`agent_id`、可选的 `home_city`、`home_country`、`home_timezone`、`base_environment`、`default_home_style`）。
   - Her 消费该事件写入首条活跃场景。庄颜不检查头像状态，不提供头像生成参数。主头像仍由用户按 Stella-Selfie 现有流程设置。

### 3.3 Gateway WS RPC（面向外部 CLI / Control UI / 运维）

保留 3 个同宿主 Gateway RPC 方法：
- `persona.contract.get`（scope: `operator.read`）：返回权威 `PersonaContractV1`、`revision`、`last_evolutions`、`capabilities`（未托管时降级读取 `PERSONA_PROFILE.md`）。
- `persona.effect.prepare`（scope: `operator.write`）：校验封闭域与可选 `expected_revision`，签发短期一次性 `receipt_id`（若相同 `transition_event_id + patch_digest` 已提交则直接返回 `status: "already_committed"`，不生成孤立 receipt）。
- `persona.effect.commit`（scope: `operator.write`）：幂等消费一次性 receipt，CAS 递增 `revision` 后逐文件同步。重复提交同一事件时只修复待同步文件，不重复应用补丁。

预提交和实际提交都会检查补丁生效后的列表。原本非空的 `common_zones`、`style_constraints` 必须保留至少一项，可在一次操作中先删除再补入。旧版档案已有的缺项不会阻塞无关更新。直接工具钩子和升级前签发的回执同样受检。失败返回 `rejected`，不新增事件、不推进版本、不写文件。

`prepare` 返回 `already_committed` 或 `commit` 返回 `committed` 时，`revision`、`updated_at` 仍指向事件首次提交的版本和时间。`current_revision`、`current_updated_at` 对应本次读取的权威记录。比如版本 3 时重放版本 2 的事件，响应中 `revision` 为 2，`current_revision` 为 3，`contract` 和文件恢复均使用版本 3。下一次更新的 `expected_revision` 应取当前版本。新增字段只在响应中出现，无需迁移 v2 存储。

---

## 4. 阶段化采访、人工审批与质量门禁

1. **零 LLM 命令与旧人设受管化**：`/persona [status | doctor | recover | init [--rebuild] [--en] | adopt [--dry-run] [--sync] | export [--sync]]`（`adopt` 别名 `import`）直接由宿主执行，零 token 消耗；支持将本机已有旧版 `1.2.0` `persona/PERSONA_PROFILE.md` 一次性无损导入为 v2 受管状态（不触碰 `SOUL.md`、`MEMORY.md`、`USER.md`、`IDENTITY.md`）。
2. **阶段化采访（Step 0–8）**：`InterviewStateManager` 将状态保存在 `openKeyedStoreV2`（`persona-interview-v2`），启动时通过 `warmupCache()` 预热内存投影供 `registerSessionExtension` 同步读取；仅在活跃采访期间由 `before_prompt_build` 按当前 Step 注入本阶段指令与对应 2 份 MBTI 参考，提交时重新读取持久化状态，要求同一会话、工作区与模式，已按序完成采访并确认覆盖范围。
3. **高危写入审批**：`before_tool_call` 对 `persona_commit_initialization` 与 `persona_rebuild_managed_profile` 返回 `requireApproval`（`severity: "critical"`、`allowedDecisions: ["allow-once", "deny"]`、超时默认拒绝）。
4. **硬质量门禁**：落盘前先在 `runPersonaQualityGate` 执行确定性五文件结构校验、必填字段校验、禁用泛陪伴/AI 话术检测、重建 freshness audit（对比独立 `snapshot:` 键中的旧稿），将 IDENTITY 基础资料与 PROFILE 逐项核对，并验证锁定的采访事实和 USER 接收偏好。SOUL 的四条 `Base Directives` 必须与模板一致，重复检测仅豁免对应章节中的固定模板行。支持可选 `api.runtime.llm.complete({ useUtilityModel: true, reasoning: "off" })` 快速审校（严禁传入 `model` 覆写）。
5. **插件配置项（`openclaw.plugin.json` `configSchema`，严格 `additionalProperties: false`）**：
   - `enablePromptInjection`（boolean，默认 `true`）：控制 `before_prompt_build` 是否注入活跃采访指导与演化稳定事实增量。
   - `enableLlmQualityReview`（boolean，默认 `false`）：控制质量门禁是否额外调用 utility model 审校。明确的 `pass: false` 始终拒绝草稿，缺少理由时给出通用提示。模型不可用、超时或无法判读结果时，保留本地校验结论，返回 `warnings` 与 `llm_reviewed: false`。
   - `llmReviewTimeoutMs`（integer，默认 `15000`，范围 `1000`–`60000`）：可选审校超时毫秒数。
   - `receiptTtlMs`（integer，默认 `300000`，范围 `5000`–`3600000`）：`persona.effect.prepare` 一次性 receipt 有效期毫秒数。
