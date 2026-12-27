# 选择式访谈

原生插件以工具返回的当前菜单为准。独立 Skill 读取[同一选项表](choices.json)。每轮只展示一个菜单。用户可回复编号、字母或原样选项。其他文字不构成答案，不把猜测转换成选项，不设填空题。普通聊天无需遵守这个格式。使用中文或英文，跟随本次语言设置。

## Step 0 覆盖确认

仅查看目标是否存在。已有内容时明确说明要重写 SOUL.md、MEMORY.md、USER.md、persona/PERSONA_PROFILE.md。IDENTITY.md 只更新受管字段，保留 Avatar。A 继续，B 取消。拒绝后立即停止。覆盖、预览和实际写入分别确认。

## Step 1 选择自己的 MBTI

展示 choices.json 中的 types，编号 1 至 16。按用户选择从 assets/mbti/mbti-index.json 的 reverse_lookup 取得推荐。只使用自选类型。

## Step 2 选择搭档

用 examples 的一句示例说明推荐。A 采用推荐，也可从 16 型直接选择。手选后只使用最终搭档资料，不沿用原推荐理由。后续偏好不会换型。

## Step 3 至 Step 5 人物资料

先选性别 A 男、B 女。从 names 对应组展示三个候选，D 换一组。年龄先展示 24、27、30 和从 16 开始每段 12 岁的七个年龄段，选范围后展示其中 12 个年龄。角色城市由经过验证的目录提供。

## Step 6 相处方式

先展示 questions.first_need_when_distressed，再按 branches 展示对应的唯一追问。各行选项 A、B、C 顺序如下。D 结束或跳过。已有合法档案时首题可选 E 保留旧偏好。首题改选清除上一分支。只有实际选择写入 [USER 区块](../../docs/protocols/interaction-preferences/v1/openclaw.md)。选择默认时不写空区块，去掉旧档案的兼容亲近值。情绪强度仅支持读取已有设置。

| 顺序 | 字段 | A | B | C |
| --- | --- | --- | --- | --- |
| 1 | `first_need_when_distressed` | `emotion_first` | `clarity_first` | `mixed` |
| 2 | `closeness_preference` | `reserved` | `respectful` | `proactive` |
| 3 | `pacing` | `slow` | `medium` | `fast` |
| 4 | `expressiveness` | `low` | `medium` | `high` |

## Step 7 称呼

A 使用“你”，B 暂不设置。已获覆盖确认且有 USER.md 时可选 C 沿用已有姓名、称呼、代词和时区。缺失项留空。不要索取私人原因、备注、时区或其他资料。

## Step 8 预览与确认

显示搭档类型、性别、姓名、年龄、称呼和一条回应示例。A 确认，B 更改相处偏好，C 重选搭档，D 更改角色资料，E 取消。没有确认不抽样、不起草、不写入。受管模式将原创建档素材作为 portrait 一次交给建档或重建工具，由插件装配五份文件并在请求宿主审批前预检。独立模式参照[起草规范](drafting-spec.md)。新档案无共同经历时允许 MEMORY 各节留空。普通开场用自然的一两句话，不介绍服务能力或配对分析。
