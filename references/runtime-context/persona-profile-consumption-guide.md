# 读取人物档案 PERSONA_PROFILE.md

[庄颜文档](../../docs/README.md) · [八个章节](#字段速查) · [完整示例](template-pack.md#7-人物档案示例) · [更新档案](../protocols/persona-update.md) · [接收偏好](../../docs/protocols/interaction-preferences/v1/guide.zh-CN.md)

“她住在杭州”“她喜欢沿河散步”“她刚才在河边”是三种不同的信息。前两种可以写进 `persona/PERSONA_PROFILE.md`。第三种需要时间线记录或当前对话作证。

## 先选信息来源

| 想知道什么 | 先读什么 | 怎么用 |
| --- | --- | --- |
| 人物是谁，日常有哪些习惯 | `IDENTITY.md` 的简要身份，再查 PROFILE 的稳定事实 | 城市和职业以最新受管档案为准。不要把人物设定当成用户经历 |
| 人物如何说话和判断 | `SOUL.md` | 参考第一人称语气与边界。PROFILE 的 `Soul` 只描述稳定倾向 |
| 用户现在需要怎样的回应 | 当前请求和获准读取的 [USER 区块](../../docs/protocols/interaction-preferences/v1/openclaw.md) | 用户说“先听我讲完”时暂停建议，保持长期偏好不变 |
| 双方有哪些约定 | `MEMORY.md` | 引用已有关系记录，避免补写共同经历或推断授权 |
| 此刻在做什么、穿什么 | 当前对话和时间线 | 缺少证据时只说通常的习惯，保留不确定性 |

受管工作区的 PROFILE 是庄颜导出的快照。**禁止直接回写受管文件。** 确认迁居或换工作等变化后，使用[更新流程](../protocols/persona-update.md)。只改用户希望被回应的方式时，直接[修改对应偏好](../../docs/protocols/interaction-preferences/v1/guide.zh-CN.md#改一个选项)。

## 字段速查

文件以 `# PERSONA_PROFILE` 开头，使用下表中的八个二级标题。单值用 `- key: value`。列表优先用缩进子项，短词也可写成 `[a, b]`。导出时，单项列表可能只写一个值，空列表可以省略。读取端按字段类型恢复列表。

| 二级标题 | 单值或结构化字段 | 列表 |
| --- | --- | --- |
| `Meta` | `schema_version`、`home_city`、`home_country`、`home_timezone`、`persona_id`、`primary_language`。受管导出还可带 `revision`、`updated_at` | 无 |
| `Identity` | `living_style`、`base_environment`、`occupation_style`、`display_name`、`age`、`gender`、`mbti`、`life_stage`、`mobility_radius` | `common_zones`、`routine_context` |
| `Soul` | `temperament`、`emotional_style`、`social_style`、`cognitive_style`、`aesthetic_bias`、兼容字段 `closeness_preference` | `values` |
| `Stable Memory` | 无 | `long_term_habits`、`long_term_preferences`、`durable_commitments`、`recurring_patterns`、`important_non_temporal_facts` |
| `Daily Rhythm Tendencies` | 可选的 `world_rhythm_constraints` | `weekday_bias`、`weekend_bias`、`morning_bias`、`afternoon_bias`、`evening_bias`、`late_night_bias` |
| `Appearance Tendencies` | `default_home_style`、`default_outing_style`、`default_exercise_style`、`appearance_priority` | `change_triggers`、`non_triggers`、`style_constraints` |
| `Scene Anchors` | 无 | `plausible_locations`、`plausible_activities`、`rare_but_possible_scenes`、`implausible_or_rare_locations`、`implausible_or_rare_activities` |
| `Constraint Rules` | 无 | `must`、`should`、`avoid`。三项都写成键值列表，`### must` 这样的标题无法替代键 |

**新建和重建**按本轮 `drafting.profile` 和[起草规范](../protocols/drafting-spec.md#81-personapersona_profilemd)填写。人物的年龄、职业或校园活动、动机、环境和兴趣必须彼此相容。仅凭 MBTI 不能推出职业、创伤或关系。先做五文件预检，再提交。

**读取或接管旧档案**时可能遇到缺项。接管要求能识别八个章节，至少有 `home_city`、`home_timezone`、`base_environment` 和 `display_name`。同时检查约束格式和可选作息。用 [`/persona adopt --dry-run`](../../docs/release-and-install.md#故障恢复与升级) 确认结果。Her 可以在没有档案时运行，读取成功也不能证明这份文件符合庄颜的新建条件。

## 怎样把字段用于场景

### 作息与跨午夜

工作日和周末习惯帮助判断某个活动通常是否合适。确有时间约束时，在 `Daily Rhythm Tendencies` 下增加一行 JSON。例中的人物深夜入睡，工作分上午、下午两段。

```markdown
- world_rhythm_constraints: {"sleep":{"start":"23:30","end":"07:00"},"work_or_study":{"ranges":[{"start":"09:00","end":"12:00"},{"start":"14:00","end":"17:30"}]}}
```

活动键为 `sleep`、`breakfast`、`lunch`、`dinner`、`work_or_study`、`exercise`、`errands` 和 `nightlife`。每项允许 1–3 段当地时间，使用 `HH:MM`，起止必须不同，允许跨午夜。单段可直接写对象，多段用 `ranges`。人物的休息时间不能代替用户暂停联系所需的本人时区。

### 地点、衣着与限制

先核对 `must`，再结合 `should` 和 `avoid` 选择与生活阶段相符的活动。`common_zones` 是常去区域。`plausible_locations` 与 `plausible_activities` 提供候选。罕见场景需要更多依据。选择穿着时，同时查看默认风格、换装触发条件与保持原样的条件。

例如，人物平时在家穿针织衫，短暂下楼无需换装。如果时间线已记录她穿着运动外套出门跑步，就沿用这条记录。不能因档案写着针织衫而覆盖已知场景。

### 旧版亲近偏好

初始化草稿将五项原值放在 USER。庄颜可将 `closeness_preference` 单独导出到 `## Soul`，供旧版读取。解析旧文件时，该键缺失还可查 `Meta`。值限于 `reserved`、`respectful` 和 `proactive`。开发时检查值是否合法。缺项时，内存对象可能省略键，也可能保留值为 `undefined` 的键。

| USER 状态 | 庄颜本人私聊 | Her 已获准的问候 |
| --- | --- | --- |
| 有有效区块 | 只用当前有效项 | 从区块读取支持的三项。缺少有效亲近值时按 `respectful` |
| 有区块但版本不支持或标题重复 | 不新增偏好规则 | 用本地默认值，不补旧值 |
| 文件或区块确实缺失 | 不从 PROFILE 补值 | 可查 PROFILE 的旧亲近值，仍缺失时按 `respectful` |
| 文件不安全或读取失败 | 不新增偏好规则 | 跳过本次检查 |

单独编辑 USER 不会更新 PROFILE、MEMORY 或人物版本。只读旧档案的应用可能继续使用建档时的值。偏好本身不授予主动联系权限。

## 对接 PersonaContractV1

Markdown 的八个标题映射到 `schema_version: "1.0"` 和七个内容分区。人物档案版本 `revision`、更新时间 `updated_at` 与[接收偏好协议](../../docs/protocols/interaction-preferences/v1/README.md)的数字版本 `1` 分别维护。

- **身份。** `Meta` 的三个 `home_*` 字段与 `Identity` 的生活方式、职业、居住环境、常去区域和日常安排进入 `identity`。需要读取职业时查 `identity.occupation_style`。
- **生活场景。** 后六个章节依次映射到 `soul`、`memory`、`rhythm`、`appearance`、`scene`、`constraints`。特殊作息单独放在顶层 `world_rhythm_constraints`。
- **补充资料。** `rich` 可保存 `persona_id`、`primary_language`、`display_name`、`age`、`gender`、`mbti`、`life_stage` 和 `mobility_radius`。`soul.aesthetic_bias` 与 `appearance.appearance_priority` 在解析时也会保留到 `rich`。演化后优先读取对应分区的当前值。

使用[完整示例](template-pack.md#7-人物档案示例)测试读取器，核对职业、姓名、作息与场景列表。仅需接收偏好的应用不必实现人物档案读取。
