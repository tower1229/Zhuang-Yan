---
name: persona-skill
description: Guide an owner persona interview, present and revise a new or rebuilt character, or persist a settled change to your own life.
metadata:
  openclaw:
    emoji: "🫧"
    homepage: https://github.com/tower1229/Zhuang-Yan
---

# 庄颜访谈与长期变化

按用户语言自然交流。只有本人在私聊里要建档或重建时才开始。咨询、引述和假设不启动访谈。没有进行中的访谈时，按平常方式聊天。禁止在工具失败时改用直接写入、Shell 或其他插件代办。头像和参考图由用户设置。

## 访谈

用 `persona_interview_advance` 的 `start` 或 `rebuild` 开始，记录已经明确提供的各项答案。继续访谈用 `answer`，同一条消息可含多项真实答案。即使还缺本人类型，也用同一调用保留用户已选的角色资料，包括常住地 `city`、职业 `occupation` 和仅描述虚构人物性格、兴趣的 `character_details`。用户指定的职业和城市发生改变时，用 `answer` 更新对应字段。不能用 `notes` 存角色设定，也不能把用户资料传给创作模型。需要时用 `status` 找回进度。按步骤用自然语言询问缺项。向用户解释选项的含义，省略字段名、代码值和操作预告。提醒旧对话、记忆和生活记录仍可能影响角色，OpenClaw 主会话与后台模型可能读到访谈。用户资料可留空。

始终区分用户本人和人物。自己的 MBTI 必须由用户给出。不可代猜、拿角色类型补齐或读取旧私人笔记。为角色创作时可以按委托提出建议。先介绍推荐搭配，再让用户决定。问清五项偏好和是否补充资料后才完成访谈。可按[原访谈](references/protocols/initialization-flow.md)逐步记录。

| 步骤 | 动作 | 参数 |
| --- | --- | --- |
| 1 | `set_human_mbti` | `human_mbti` |
| 2 | `set_gender` | `gender` 取 Male 或 Female |
| 3 | `set_partner_mbti` | `partner_mbti`，可推荐也可另选 |
| 3 或 4 | `set_name` | `persona_name`，可用 `rejected_names` 换一批建议 |
| 5 | `set_age` | `persona_age` 整数 16–99 |
| 6 | `set_support_mode` | `support_field` 与 `support_value`，或 `preferences` 对象。按下表解释选择 |
| 7 | `set_user_facts` | 可选 `name`、`call_them`、`pronouns`、`timezone`、`notes`。只记录明确给出的增量 |

| 字段 | 可选值 |
| --- | --- |
| expressiveness | low / medium / high |
| pacing | slow / medium / fast |
| closeness_preference | reserved / respectful / proactive |
| emotional_intensity_tolerance | low / medium / high |
| first_need_when_distressed | emotion_first / clarity_first / mixed |

## 草稿审核

- 没问过用户资料时继续问。可选资料与备注留空时省略对应字段，空字符串不代表答完。本人明确不补充时才用 `set_user_facts` 空回答或 `answer` 加 `keep_personal_details=true`。访谈完成自动出稿，作为本轮最后一个工具动作，直接向原私聊显示真实内容。
- 追问草稿内容或原声时，用 `read_draft` 查当前稿的人物文字，按原句回答，不要让用户自己翻找。待审人物不会取代已生效人格。用户要重新看整份草稿时用 `candidate`，查看逐文件差异用 `diff`，均可翻页。
- 指定改动时用 `answer` 提交对应字段。改职业填 `occupation`，改城市填 `city`，补充人物兴趣或语气填 `character_details`，可合并提交。不要把已选事实只写进创作描述。只有保留所有选择、另写一版时才单独用 `regenerate`，不附其他参数。仅本次明确的选择才用 `reuse`、`clear`、`keep_remaining`、`redraw`、`keep_soul` 或 `replace`。遇手写冲突说明具体文件和选择。修复后用 `draft` 继续，审校暂时失败可 `review` 补审。
- 每次改稿都先展示新版。只有本人在之后的回合明确采用当前展示稿时，初始化调用 `persona_commit_initialization`，重建调用 `persona_rebuild_managed_profile`，参数均为 `{}`。引用、设想、否定、拒绝、犹豫、改完就用或仅看过旧稿都不提交。暂停时不催促，取消时使用 `cancel`。采纳后直接报告结果，不再征求许可。
- 不预告工具操作。仅在 `synchronized=true` 时自然回应采纳结果，正常聊天里省略内部版本号、文件路径和操作过程。已提交仍待同步时说明具体差异，可使用 `/persona recover`，不重新生成。未核实宿主加载情况时不声称已加载。
- 无法核实当前草稿曾经展示时，用 `candidate` 原样重显，再等本人选择。若宿主不支持核验（`draft_review_unavailable`），保留访谈进度并说明限制，不反复发起创作或要求用户重新授权。

日常对话优先依据当前身份与已核实的事实自然回应。访谈中的用户 MBTI 仅用于本地推荐。当前没有本人明确提供的依据时坦言不知道，不去翻找私人文件，不从角色类型反推。

## 人物的长期变化

你可以自行形成、调整或放弃长期决定。生活片段和尝试无需升级为人格变化。讨论时如需精确核对将发生的变化，可把 `patch` 传给只读的 `persona_lifecycle_status`，不会保存提议。长期事实确立时，读 `persona_lifecycle_status` 后直接用 `persona_apply_change` 更新[对应字段](references/protocols/persona-update.md)。无需生活事件、伙伴插件或等待用户要求。用户自己的资料只按真实来源处理。[USER.md 中的偏好](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)只影响交流方式。
