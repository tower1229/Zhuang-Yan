# 长期事实变更

Agent 依据语境决定哪些变化已经稳定。试验、临时状态与假想无需改变人格。本人资料和重建草稿有各自的流程。

## 受管范围

受管工作区禁止直接写入 PROFILE 或 IDENTITY。工具不可用、拒绝或超时，均不能改用文件工具重试。独立 Skill 只能提供建议，无法替受管记录提交更新。

| `type` | 允许的变更字段 |
| --- | --- |
| `relocation` | 必填 `city`，可选 `country`、`timezone`，须能定位同一目录城市 |
| `career_change` | `occupation_style` |
| `durable_rhythm_change` | `windows`，格式见[时间偏好](../runtime-context/persona-profile-consumption-guide.md#可选时间偏好) |
| `appearance_style_shift` | `default_home_style`、`default_outing_style`、`default_exercise_style`、`aesthetic_bias`、`style_constraints_add/remove` |
| `living_environment_change` | `base_environment`、`common_zones_add/remove`、`plausible_locations_add` |
| `durable_habit_change` | `long_term_habits_add/remove`、`durable_commitments_add`、`important_non_temporal_facts_add`、`plausible_activities_add` |

`_add/remove` 表示两个独立的数组参数，分别以 `_add` 或 `_remove` 结尾。一次只提交一种类型。所在地改变时重算地点字段，旧环境仍归原城市，直到提供新环境。

## Agent 工具

先查 `persona_lifecycle_status` 的当前 `revision`。例如版本 8 时，将已决定的职业变动直接交给 `persona_apply_change`。

```json
{"expected_revision":8,"patch":{"type":"career_change","occupation_style":"园艺师"}}
```

相同版本、相同改动重投返回原结果。遇 `stale_revision` 先核对现况，勿自动套在新版。`pending_projection` 说明先前改动待同步。确认正式版本和同步结果后再报告。无需生活事件或其他插件。

`persona_lifecycle_status` 不带参数时返回现状。讨论时可以只传 `patch` 计算逐字段的 `changes` 和目标文件。没有差异时返回空数组。预览不创建操作、票据或记录，真正写入仍需使用本次观察到的版本。

`persona.contract.get` 只读管理状态、版本和能力。旧版 `persona.effect.prepare` 与 `persona.effect.commit` 仅兼容核实旧结果，不能写入。
