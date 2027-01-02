# 本人私聊中的人物访谈

[入口](../../SKILL.md) · [创作](drafting-spec.md) · [安装与恢复](../../docs/release-and-install.md)

本人在 WebChat 私聊中提出建档或重建需求，用 `persona_interview_advance` 的 `start` 或 `rebuild` 开始。一次多答用 `answer`，按以下顺序核对。`status` 可查最早缺项。旧对话和记忆仍会影响新角色。不向用户索要图片。可自然表达修改、暂停和取消，也可以用 `/persona init`、`/persona init --rebuild`、`/persona resume`、`/persona cancel` 或 `/persona back N`。支持中文和 `--en` 英文。

## Step 1　用户的 MBTI

用 `set_human_mbti` 记录四字母类型，供本地推荐使用。用户的类型不进创作请求。

## Step 2　人物性别

用 `set_gender` 记录本人选择的 `Male` 或 `Female`。没有回答时不要猜。

## Step 3　人物类型

告诉用户推荐结果，允许选择其他类型。用 `set_partner_mbti` 锁定。本人接受推荐并给出名字时可直接进入命名。

## Step 4　名字

主 Agent 可以按姓名的读音、文化和人物气质提三种候选，也可以直接采用用户给出的任意语言姓名。换一批时注意避开本次已拒绝的名字。用 `set_name` 保存最后的 `persona_name`。推荐不另启模型调用。

## Step 5　年龄和生活锚点

`set_age` 接受 16–99 的整数。可用 `/persona occupation TEXT` 锁定职业。城市可以在开始时用 `--city CC/City` 或 `--region CC` 选择。人物常住地不会替用户设置时区。

## Step 6　接收偏好

通常一次问一项，也可以提交用户明确给出的多项答案。用 `set_support_mode` 写入 `preferences` 对象，或提供 `support_field` 和 `support_value`。

| 顺序 | 字段 | 选择一 | 选择二 | 选择三 |
| --- | --- | --- | --- | --- |
| 1 | `expressiveness` | `low` | `medium` | `high` |
| 2 | `pacing` | `slow` | `medium` | `fast` |
| 3 | `closeness_preference` | `reserved` | `respectful` | `proactive` |
| 4 | `emotional_intensity_tolerance` | `low` | `medium` | `high` |
| 5 | `first_need_when_distressed` | `emotion_first` | `clarity_first` | `mixed` |

逐项解释见[接收偏好](../../docs/protocols/interaction-preferences/v1/guide.zh-CN.md)。本人可用 `/persona reuse FIELD` 明确复用，`/persona clear FIELD` 明确清除。`/persona keep-remaining` 用于保留未答项的兼容路径。旧的批量跳过参数不会自动转成删除。

## Step 7　用户资料

只收集本人希望新增或修改的 `name`、`call_them`、`pronouns`、`timezone` 和一条 `notes`。可全部保留。`set_user_facts` 不带其他参数表示不新增用户事实。时区采用 IANA 名称。已有同文备注默认不重复，确需再添加一次时本人用 `/persona repeat-note`。

## Step 8　展示并等本人选定

访谈完成后自动生成、审校并展示实际人物和变更范围。`read_draft` 仅读当前稿的人物部分，供本人在原私聊追问细节时引用。它不返回本人资料和文件计划，不登记展示或采纳。`candidate` 向本人重显完整草稿，`diff` 查文件差异。本人可以在后续回合用自然语言要求调整或采纳。改稿后必须重新展示，不能把曾经表态的意向套用到新稿。重建期间原人物仍然生效。

职业、城市等已选事实和创作描述各用自己的访谈字段。改稿用 `answer` 只提交需要调整的字段。`regenerate` 单独使用，仅在保留原有选择的前提下重写。模型返回的职业必须与用户选定的职业一致，冲突稿不会进入展示或采纳。

当本人明确选定之前展示的当前稿时，仅调用与访谈目标匹配的提交工具。原稿审校暂时不可用时可补审。采纳前后检查结果和待同步文件。
