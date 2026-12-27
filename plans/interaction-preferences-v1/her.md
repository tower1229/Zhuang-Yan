# Her 开发计划 · 时间线与主动问候

[总览](README.md) · [协议 P1](protocol.md) · [庄颜计划](zhuang-yan.md) · [联合验收](acceptance.md)

**独立交付目标**　不安装庄颜也能使用时间线和现有问候功能。手写或第三方提供的 v1 区块可以调整问候时机与措辞。所有路径相对于 Her 仓库。仅本计划中的候选改动需要实施，不依赖庄颜的包、私有 Store、工具名或提示词。

**依赖**　H0 先验证宿主能力。H1 → H2 消费 P1。H3 单独实现临时免打扰，不依赖偏好文件。H4 验收单装，并以显式传入的候选包执行联合测试。

## H0　建立可复现的基线

- 在 `src/runtime/openclaw_plugin_runtime.test.ts`、`src/engagement/engagement_hooks.test.ts` 和隔离宿主探针中验证 `heartbeat_prompt_contribution` 运行范围。检查选定 Agent、工作区、所有者任务、投递目标与联系人是否能可信对应。验收记录信号类别，不记录身份原值。
- 核对 `message_received` 能否验证私聊来源、联系人、时间、引用标记及重复消息。自动任务与普通私聊使用不同的信任证据。身份不明不读私人文件，不修改免打扰。用户范围无法验证的主动任务保持静默。缺少可信正向路径时阻断相应功能验收。
- 固定模拟时钟，记录现有判定、预留、回执和失败恢复。保留主动问候默认关闭、睡眠窗、洗澡避让、活动时段、拒收、多人保护、未回复惩罚、CAS 及重复回执防护。现有采访轮跳过提取的逻辑另行保留。

## H1　独立读取三个字段

建议新增 `src/engagement/interaction_preferences.ts`。只暴露当前问候所需的三个可选枚举与读取状态，沿用 P1 的 Markdown 绑定和离线测试向量。无需引入另一仓的解析器、JSON 客户端或插件探测。

1. 在 `src/runtime/openclaw_plugin_runtime.ts` 的 `registerGreetings` 中提供按需读取能力。先验证启用状态、Agent 和可信用户范围。禁用、普通时间线查询、背景提取、非目标 Agent 均不因本功能读取 USER。读取限定在当前工作区，每次合格检查至多一次，文件 I/O 放在 CAS 重试回调之外。
2. 在 `src/engagement/engagement_hooks.ts` 中将标准化值传给判定与问候生成。仅无文件或无偏好区块时沿用旧 PROFILE 的亲近字段。存在合法区块时，支持部分字段，缺项按本地默认。非法字段或未知版本不能激活旧 `proactive`。契约值无效时使用相应默认规则。文件访问出错或无法验证权限时，本次主动检查走 `declineGreeting`，不使用上次成功值。
3. 不把偏好写入时间线事件、旧人格缓存或另一份用户档案。不在 Her 的普通 `before_prompt_build` 重发接收偏好，也不更改 `agent_end` 对人物生活事实的提取。保留现有问候决策摘要，避免加入用户正文或新身份信息。

## H2　问候决策和措辞使用同一份输入

| 字段 | 生效位置 | 具体行为 |
| --- | --- | --- |
| `closeness_preference` | `src/engagement/should_send_proactive_greeting.ts` | 传入已解析的有效亲近值，沿用原倍率且只应用一次。人物合同继续提供时区和作息 |
| `expressiveness` | `src/engagement/engagement_hooks.ts` | 获准后选择含蓄关心、自然表达、明确表达。缺失时沿用简短低压力的问候 |
| `emotional_intensity_tolerance` | 同上 | 限制情绪强度，低刺激时收敛人物场景中的兴奋语气。高耐受不强制夸张 |
| `pacing`、`first_need_when_distressed` | 不消费 | 单改其中任何一项，判定结果与问候指令保持相同 |

**时间公式**　静默门槛为 `max(4, baseIdleHours × idleMultiplier)` 小时，最短间隔为 `minHoursBetweenCheckins × intervalMultiplier` 小时。沿用现有两位小数精度，比较未舍入的实际经过时间。达到门槛只表示这一项满足。

| 偏好 | 静默倍率 | 间隔倍率 | 默认静默 7h | 默认间隔 24h | 连续未回复达到默认阈值 2 次后，静默基数 72h |
| --- | ---: | ---: | ---: | ---: | ---: |
| reserved | 1.5 | 1.5 | 10h30m | 36h | 108h |
| respectful 或缺省 | 1 | 1 | 7h | 24h | 72h |
| proactive | 0.75 | 0.85 | 5h15m | 20h24m | 54h |

现有 `personaCue` 可能附带旧亲近值。生成问候时只允许最终有效值出现一次，不能同时携带新旧相反指令。即使没有人物档案或 `emotional_style`，合法的三个偏好也能生效。情绪和习惯仅作场景素材。继续要求至多一条简短、低压力问候，禁止追发。所有未通过判定的分支不得贡献鼓励投递的提示。

**测试**　在 `should_send_proactive_greeting.test.ts`、`engagement_hooks.test.ts` 与新增解析单测验证 27 个完整组合、缺项、C 系列、时间边界、禁用路径和新旧冲突。断言判定快照、问候约束、预留次数与匹配回执，不用模型回复代替程序断言。

## H3　仅增加临时免打扰

这是 Her 的私有时间状态。它不改变五项偏好，也不参与人格演化。

- **状态**　在 `src/engagement/engagement_contract.ts` 的现有记录中添加可选的 `contact_pause`。取值为 `{ kind: "until", until_utc: string }` 或 `{ kind: "until_confirmed" }`。前者保存 UTC 截止时间，后者等待用户明确恢复。旧记录缺字段视为未暂停。在 `checkEngagementState` 验证类型与时间。损坏记录保持静默并报告原因，不自动修复。沿用 `src/engagement/engagement_state.ts` 的原子更新，验证旧记录的读取和降级。
- **入口**　在 `handleTypedMessageReceived` 先去重并核验来源。首版只接受明确、整句的当日暂停，例如“今天别来找我”“今天不要主动联系我”及对应英文。排除引述、转述、提问、否定、过期或乱序消息。先识别限时请求，避免被现有宽泛拒收匹配成永久拒收。普通拒收继续按原规则处理。
- **时间**　按消息时间和接收者已确认的 IANA 时区计算下一个本地日期的起点，禁止使用人物时区或简单加 24 小时。核对 `proactiveGreeting.userTimezone` 或宿主用户时区的来源，运行环境自动回退的时区不能视为已确认。时区不明时使用 `until_confirmed` 并提示核对，不能推测恢复时间。
- **优先级**　永久拒收与临时暂停各自独立。普通来信可正常获得回复，不解除暂停。用户明确恢复主动联系时才可按现有身份与同意检查处理。暂停自然到期只恢复问候资格检查，不清除永久拒收，不补发消息。
- **并发**　在现有 Store 更新中检查暂停，未到期返回 `temporarily_paused` 且不新增预留。若已有发出中的任务，抑制后续新预留并按原规则核对在途回执，不承诺撤回已交宿主的投递。重复、延迟和其他联系人的消息不得缩短限制。
- **验收**　扩展 `engagement_state.test.ts`、`engagement_hooks.test.ts` 和判定单测。覆盖旧记录、到期前后、跨夏令时、永久拒收叠加、并发、重启、未知时区与恢复。回退到不识别新暂停状态的旧版本前须关闭问候，核实仍生效的限制后才能重新开启。

## H4　发布证据与范围

1. 更新 `docs/proactive-greeting.md`、`docs/testing-guide.md`、`docs/tri-component-contract-v2.md`、中英文 README 和 CHANGELOG。文档明确三个消费字段、两个忽略字段、来源优先级、问候默认关闭、临时暂停与永久拒收的区别。
2. 在 Her 仓库运行 `npm run verify`，按现有 CI 在 UTC 和 Asia/Shanghai 运行 `npm run test:unit`，构建后运行 `npm run test:e2e`。使用隔离 Gateway、模拟模型、模拟投递与合成时间，不修改用户真实任务。
3. 为 [联合验收](acceptance.md) 提供单装报告、候选包和独立双装作业。常规 CI 无需下载庄颜。双装作业只接收已构建的候选包路径及公开样例，禁止引用相邻仓库源码。无需新建调度器、跨插件接口、对话阶段表或模型分类器。
