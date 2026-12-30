# 庄颜的人格与互动设计

[文档首页](README.md) · [五项行为](#5-接收偏好与普通对话) · [私聊范围](#私聊范围与验收证据) · [演化接口](#长期变化如何生效) · [安装排障](release-and-install.md)

庄颜把“这个人是谁”和“你希望得到怎样的回应”分开处理。前者是人物事实，由插件维护版本；后者由用户决定，保存在 [`USER.md` 的公开列表](protocols/interaction-preferences/v1/openclaw.md)。调整接收偏好时，人物的工作、来历和价值判断都应保持稳定。

## 1. 从访谈到对话

```mermaid
flowchart TD
    I["同一会话的语义访谈"] --> A["人物选择、名字共鸣与年龄级联抽样"]
    I --> B["完整 5 维接收偏好（重建可一键沿用）"]
    A --> C["5 阶段推导：PROFILE、纯语言 SOUL、IDENTITY"]
    B --> R["固定的行为规则"]
    R --> M["MEMORY 受管块（保留外部长期记忆）"]
    B --> U["USER 公开区块（保留已有 Notes）"]
    C --> P["双层质量门禁、审批与原子提交"]
    M --> P
    U --> P
    P --> S["受管记录和文件定点同步"]
    S --> F["工作区的 USER.md"]
    T["用户手动编辑"] --> F
    F --> D["庄颜在合格私聊（含 Dashboard）读取已选偏好"]
    F --> H["可选消费者按需读取"]
    D --> X["当前请求优先，再应用本轮规则"]
```

原生插件执行受管流程。独立 Skill 仅在确认工作区未受管时按[起草规范](../references/protocols/drafting-spec.md)生成文件。第三方也能直接实现[公开协议](protocols/interaction-preferences/v1/README.md)，无须访问庄颜的工具、RPC 或存储。

## 2. 语义访谈与 5 阶段起草

| 阶段 | 输入和动作 | 必须守住的边界 |
| --- | --- | --- |
| Step 0 | 检查五个目标，已存在则披露重写与定点 patch 范围 | 重写 `SOUL.md` / `PERSONA_PROFILE.md`；定点更新 `IDENTITY.md`、`USER.md`（留 `Notes`）、`MEMORY.md`（留标记外长期记忆）。旧版未绑定采访由本人用 `/persona resume` 恢复 |
| Step 1 | 直接输入 4 位用户 MBTI（无 16 项菜单） | 确定性反查搭档推荐；只使用本轮输入，不读取旧人格 |
| Step 2 | 2 选项人物性别（`Male` / `Female`） | 仅二选一 |
| Step 3/4 | 合并呈现推荐 MBTI 与 3 个动态英文候选名 | 严格按性别与 MBTI 气质生成，排除旧名与已拒名；支持换一批、自定义中英文名、直接改 MBTI |
| Step 5 | 直接输入 `16–99` 整数年龄（无年龄段菜单） | 年龄直接驱动 `life_stage`、`<= 22` 默认校园/学生语境、作息与活动半径 |
| Step 6 | 完整 5 维[相处方式](../references/protocols/initialization-flow.md#step-6-采集完整-5-维交互偏好) | 每轮 1 项（<= 3 选项）；重建时检测已有偏好（完整 5 项支持一键沿用 / 修改 / 重选；部分 1–4 项支持沿用已有项并只补齐缺失项） |
| Step 7 | 展示保留的 `USER.md` 摘要与已有 `Notes` | 补齐缺失称呼与显式询问代词，追加 1 个可跳过的开放习惯/边界问题 |
| Step 8 | 自然搭档视角预览、修改跳转或确认 | 禁止粘贴原始用户选项文案；确认后锁定抽样，走 5 阶段起草与 `{ profile, projections: { soul, memory, identity, user } }` 预检提交 |

进入 Step 8 确认后，用 `node:crypto.randomInt` 锁定本轮抽样，并按 5 阶段流水线推导：
1. **Name Resonance**：基于中/英文名文化意象校准氛围与色温，不覆盖 MBTI、年龄或城市；
2. **Life Stage & Sample**：`age <= 22` 默认校园/学生语境，将锁定的城市、职业/校园活动、环境、审美、双兴趣与倾向锚点融合成真实日常；
3. **Origin Arc**：从 6 类原型（`顺生型` / `自由试错型` / `早熟承担型` / `安静成形型` / `失落转译型` / `被偏爱型`）中择一构思 Origin Arc Card，压缩为 3–5 句无斜体的 Origin Paragraph，不强套悲情代价模板；
4. **Five-File Synthesis**：全篇统一 `interview_language`（中文 `SOUL.md` 的 `Base Directives` 必须写自然中文），将 `execution_trigger_protocol` 落成 `MEMORY.md` 的 3–4 条支持动作与 2 条避让模式；
5. **Preflight & Commit**：通过本地门禁与可选审校后提交审批。

每个 Agent 和工作区记录最近三次已提交的素材并去重；城市候选耗尽时先放宽最早排除项。改稿、重启和审批重试沿用同一份素材。具体候选地区见[离线城市库](../assets/cities.md)。

## 3. 双层质量门禁、审批与持久化

`persona_interview_advance` 提供语义步骤推进、状态查询、分页参考与草稿预检。采访状态位于 `persona-interview-v2`。提交前重新核对持久化状态、会话、工作区、步骤、模式与覆盖范围。

1. **第一层（确定性本地门禁）**：`preflight`、审批前钩子和正式提交共用 `reviewDraft` 与 `runPersonaQualityGate`，检查：
   - 五文件完整性、8 章节结构、实质性 `life_stage`（非纯数字年龄）、`>= 3` 个时段倾向、`Constraint Rules` 每条 `>= 6` 字；
   - `SOUL.md` 语言纯净（中文 `SOUL.md` 禁止英文模板 `Base Directives`，需 `>= 3` 条实质中文指令）、3–5 句 Origin Paragraph（无占位符、无整段斜体）、`Core Truths` 标记内第一人称原则数量；
   - `MEMORY.md` 四节结构、支持/避让实质条目数、零泛化授权声明、零关系标签、零旧人格替换历史；
   - 跨文件事实一致性、用户信息隔离，以及重建时的分章节查重（连续 12 汉字 / 8 英文词或三元组 Jaccard > 0.65）。
2. **第二层（可选 Utility-Model 审校）**：开启 `enableLlmQualityReview` 时，提交阶段调用 `api.runtime.llm.complete` 的 utility model（关闭推理，不覆盖模型）审校真实感、偏好执行一致性与边界合规。明确 `pass: false` 拦截写入；不可用、超时或无法解析时返回降级警告与 `llm_reviewed: false`，仍强制执行第一层本地门禁。
3. **宿主审批**：`before_tool_call` 保护 `persona_commit_initialization` 和 `persona_rebuild_managed_profile`。仅允许 `allow-once` 或 `deny`，超时拒绝；等待审批时释放工作区队列并防重入，提交时再次核验。
4. **原子提交与定点同步**：`PersonaLifecycleService` 按工作区串行协调写入，`openKeyedStoreV2` 原子提交权威合同，再逐文件同步：`SOUL.md` 与 `persona/PERSONA_PROFILE.md` 重写，`IDENTITY.md` / `USER.md` / `MEMORY.md` 定点更新受管区域并保留各自外部内容。写入中断按[恢复步骤](release-and-install.md#故障恢复与升级)处理。

### 状态和工作区

| 位置 | 内容与恢复方式 |
| --- | --- |
| `persona-lifecycle-v2` 下的 `persona:<scope>` | 受管 `PersonaContractV1`、`revision`、最近 200 个事件、最多 32 个有效回执和同步进度。范围来自 Agent ID 与规范化工作区路径 |
| `snapshot:<scope>:<uuid>` | PROFILE、SOUL 和 MEMORY 草稿。先写快照再提交指针，保留旧版快照兼容读取 |
| `event:<hash(scope, event_id)>` | 从主记录移出的事件及其摘要。归档失败停止提交，避免丢失判重依据 |
| 待同步计划 | 保存文件清单、受管身份字段、写入前摘要和临时 USER 草稿。完成 USER 后清除其草稿。计划完成前拒绝新演化 |
| 工作区 | [PROFILE](../references/runtime-context/persona-profile-consumption-guide.md) 与 `SOUL.md` 重写；`IDENTITY.md` 保留 `Avatar`/`Appearance`；`USER.md` 保留已有 `Notes`；`MEMORY.md` 保留 `BEGIN/END` 标记外的长期记忆 |

多 Agent 时优先使用宿主解析的工作区。Windows 规范化路径时忽略大小写，单文件替换遇到占用会短暂重试。存储不可用时停止写入，内存实现只用于测试。

## 4. 配置

以下键位于 `plugins.entries.persona-plugin.config`。未定义的键会被拒绝。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `enablePromptInjection` | `true` | 采访、授权提醒、稳定事实增量和逐轮偏好的总开关 |
| `enableInteractionPreferences` | `true` | 仅控制逐轮偏好 |
| `ownerDeviceId` | 空字符串 | 旧环境可限制专用 webchat / Dashboard 设备。仅使用 64 位小写十六进制公开设备 ID。共享设备留空，不填写令牌或私钥 |
| `enableLlmQualityReview` | `false` | 是否在写入时增加第二层 utility-model 审校 |
| `llmReviewTimeoutMs` | `15000` | 可选审校超时，1000–60000 毫秒 |
| `receiptTtlMs` | `300000` | 演化准备回执有效期，5000–3600000 毫秒 |

## 5. 接收偏好与普通对话

`buildInteractionGuidance` 对每个有效答案选择一条固定规则。起草、可选审校和本人私聊复用同一组动作。五项各有三个选项，共 243 种完整组合。

| 字段 | 第一个选项 | 第二个选项 | 第三个选项 |
| --- | --- | --- | --- |
| `expressiveness` | `low` 留意行动细节 | `medium` 用一个细节简短回应 | `high` 直接说出欣赏或关心 |
| `pacing` | `slow` 等对方准备好再给建议 | `medium` 每次一点，跟随对方 | `fast` 开场后尽快给出一个可执行的下一步 |
| `closeness_preference` | `reserved` 遇到退缩就停止追问 | `respectful` 深入前先征询 | `proactive` 允许一次低压力邀请，沉默或拒绝即停 |
| `emotional_intensity_tolerance` | `low` 平静、直白 | `medium` 有分寸地呼应 | `high` 可以明显共鸣，不替对方升级情绪 |
| `first_need_when_distressed` | `emotion_first` 新困扰先回应感受 | `clarity_first` 先分清事实与推断 | `mixed` 开场简短兼顾两者 |

**规则如何合用。** 选择 `clarity_first` 时，首句只陈述事实和可以得出的结论，安慰放在后面。若同时选择 `fast`，接着给一个不需要再回复就能着手的动作。已经谈过感受、现在要求办法时，直接推进。翻译、计算等普通任务直接处理。输出内容始终受当前明确要求和拒绝约束。

新建和重建要求唯一、规范的 USER 列表。PROFILE 草稿省略接收偏好，插件只把亲近值投影到 `## Soul` 供旧消费者读取。接管旧档案时，仅在 PROFILE 缺少亲近值时尝试从 USER 补入。日常读取只使用当前有效项，手改 USER 不回写 PROFILE 和 MEMORY，不改变版本。

### 私聊范围与验收证据

受管记录及投影同步后，用户无需额外授权。普通路径使用 [OpenClaw 的公开提示钩子](https://docs.openclaw.ai/plugins/hooks/prompt-and-session)。以下检查只约束庄颜新增的读取与提示，宿主加载的启动文件另计。

1. **核对身份。** 优先使用当前 Agent 的 `owner-private` 受众并检查 `assertMemoryAudienceCurrent()`。缺少受众时，可由工具工厂提供本轮 `senderIsOwner`，按 `runId` 核对 Agent、工作区、会话、渠道、账户与发送者。拒绝非本人信号或来源冲突。
2. **读取一次。** `before_prompt_build` 只读绑定工作区的 `USER.md`，上限 256 KiB。拒绝链接、多重硬链接、非法 UTF-8 和不稳定读取。不附加自由文本备注，也不为此调用模型。
3. **选择一条投递路径。** 默认用 `prependContext` 把规则附在当前用户消息旁，`prependSystemContext` 放授权提醒、演化摘要和适用范围。历史回放时只用本轮标记，当前没有规则时也忽略旧块。宿主已授予 `hooks.allowModelRequest` 时改用 `before_model_request`，复核受众和权限后追加到当前内嵌 `turn` 的系统指令。
4. **清理本轮状态。** `agent_end` 释放身份和待发指令。未收到结束通知时最多保留 128 轮，先淘汰最早的记录。下一轮重新读文件。

| 场景 | 庄颜如何处理 |
| --- | --- |
| 本人主会话、Dashboard 私聊（`agent:<id>:dashboard:<uuid>`）或直接私聊，有新鲜的私有受众 | 核对 Agent 和路由，直接私聊还须对端与发送者一致 |
| 主会话 webchat 或 Dashboard 私聊，宿主没有提供受众 | 核对同一轮的主人身份或专用设备配置；验证渠道、会话键与发送者一致 |
| 其他渠道未提供受众 | 同轮主人身份和私聊对端都必须匹配，主会话还需明确的私聊类型 |
| 群聊、非本人、身份不明、沙箱、跨会话、来源冲突、后台或自动任务 | 跳过偏好读取和追加 |
| 未受管、Agent 或工作区失配、投影未完成、相关开关关闭、宿主禁止会话访问或提示修改 | 跳过偏好读取和追加 |
| 活跃采访或明确初始化请求 | 优先处理采访 |
| 文件缺失、不可读或没有有效选项 | 不新增规则，保留正常的授权提醒与演化摘要 |

在隔离的 OpenClaw `2026.12.21` 中，回环模型验证 webchat 的实际请求，此外用宿主探针和单测覆盖不同身份与 Dashboard 私聊路径。规则可重现，模型回复仍需[单独测评](persona-initialization-evaluation.md)。

## 长期变化如何生效

### 建档后写入首个场景

两种提交工具成功落盘时，在 `details` 和 `content[0].text` 的结果中返回 `lifecycle_event`。`persona_lifecycle_v2` 记录 `action`（`initialized` 或 `rebuilt`）、`revision`、`workspace_dir` 和 `agent_id`，可附城市、国家、时区、默认环境和居家穿着。Her 核验后可写入首个场景。事件不携带头像状态或生成提示。`/persona recover` 不重放工具钩子。

### 已确认的稳定变化

Her 的 `timeline_transition` 持久化成功后，可在 `transition.persona_effect` 返回 `after_tool_call_v2` 载荷。庄颜监听的宿主钩子名为 `after_tool_call`。核对工具、成功状态、作用域、事件 ID、补丁和摘要后，`applyDirectEffectAndSync` 直接提交并同步，不创建独立回执。错误不阻断正常对话。

| 允许域 | 可改变的事实 |
| --- | --- |
| `relocation` | `city`，可附 `country` 和 `timezone`。仅此项还会更新 IDENTITY 地理字段 |
| `career_change` | `occupation_style` |
| `durable_rhythm_change` | `windows`。允许睡眠、三餐、工作学习、锻炼、办事和夜生活，每项 1–3 个起止不同的 `HH:MM` 区间 |
| `appearance_style_shift` | `default_home_style`、`default_outing_style`、`default_exercise_style`、`aesthetic_bias`、`style_constraints_add`、`style_constraints_remove` |
| `living_environment_change` | `base_environment`、`common_zones_add`、`common_zones_remove`、`plausible_locations_add` |
| `durable_habit_change` | `long_term_habits_add`、`long_term_habits_remove`、`durable_commitments_add`、`important_non_temporal_facts_add`、`plausible_activities_add` |

补丁不改 MBTI、用户偏好或头像。原本非空的 `common_zones` 与 `style_constraints` 不能删空，可在一次补丁内完成替换。校验不通过则拒绝提交。演化后用 `[PERSONA_STABLE_UPDATES revision=<N>]` 提示变化，无需重写 SOUL。

### 授权客户端的 Gateway RPC

| 方法 | 权限 | 行为 |
| --- | --- | --- |
| `persona.contract.get` | `operator.read` | 读取合同、版本、演化与能力。未受管时可读取已有 PROFILE |
| `persona.effect.prepare` | `operator.write` | 校验封闭补丁及可选 `expected_revision`，签发短期一次性 `receipt_id`。已提交的同一事件返回 `already_committed` |
| `persona.effect.commit` | `operator.write` | 再次校验并消费回执。相同 ID 和摘要重放只修复待同步文件，摘要冲突则拒绝 |

重放时 `revision` 和 `updated_at` 对应原事件，`current_revision` 和 `current_updated_at` 对应当前档案。下一次修改应使用当前版本。详见[更新规范](../references/protocols/persona-update.md)。

## 维护者代码索引

源码各目录在 `src/` 下。安装包运行 `dist/index.js`。

| 要理解的规则 | 先读这些模块 |
| --- | --- |
| 语义访谈、抽样和 5 阶段起草 | `interview/interview_state.ts`、`interview/interview_transitions.ts`、`interview/interview_prompts.ts`、`interview/drafting.ts`、`sampling/` |
| 选项到动作 | `contracts/support_reception.ts`、`contracts/interaction_guidance.ts` |
| 身份、Dashboard 范围、提示与最终请求 | `runtime/interaction_scope.ts`、`runtime/interaction_context.ts`、`runtime/interaction_request.ts` |
| 双层质量门禁与可选审校 | `runtime/draft_review.ts`、`quality/quality_gate.ts`、`quality/profile_validation.ts`、`quality/draft_consistency.ts`、`quality/freshness.ts`、`quality/model_review.ts` |
| 提交、定点导出和恢复 | `runtime/persona_lifecycle_service.ts`、`storage/`、`runtime/workspace_projection.ts`、`profile/user_file.ts`、`profile/memory_file.ts`、`profile/` |
| 宿主与联动入口 | `runtime/register_persona_plugin.ts`、`runtime/after_tool_call_effect.ts`、`rpc/`、`commands/`、`tools/` |

扩展行为时同时核对类型、字段白名单、校验、动作、投影、协议向量和测试。新增演化字段还要同步 `PersonaPatchV1`、`PATCH_FIELDS` 与补丁应用逻辑。
