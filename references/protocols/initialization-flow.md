# 语义式人格访谈流程

原生插件以工具 `persona_interview_advance` 返回的当前步骤指令为准；独立 Skill 遵循本文档的同等步骤。整场访谈锁定单一 `interview_language`（中文或英文），除用户明确要求切换外不得混用语言。

交互原则：
- 不使用超过 5 个选项的长菜单（不设 16 选项 MBTI 菜单、不设年龄段二级菜单）。
- MBTI、年龄、自定义名字与补充说明直接接受语义输入；二选一与 5 维偏好每轮只问一项，选项不超过 3 个。
- 普通聊天无需遵守访谈格式；未显式触发初始化或重建时不进入本流程。

## Step 0 覆盖范围披露与确认

仅检查五个目标文件是否存在，进入 Step 1 前不读取旧人格正文。若任一目标已存在，必须明确披露写入边界并等待用户确认（A. 继续 / B. 取消）：

- **整文件重写**：`SOUL.md`、`persona/PERSONA_PROFILE.md`
- **仅定点更新受管区域**：
  - `IDENTITY.md`：只更新受管字段，保留 `Avatar` / `Appearance` 及其他外部字段
  - `USER.md`：只更新受管字段与交互偏好，保留已有 `Notes`
  - `MEMORY.md`：只更新 `<!-- PERSONA-SKILL:MEMORY:BEGIN/END -->` 受管块，保留标记外的 OpenClaw 长期记忆

用户拒绝、取消或改换话题时立即停止，不改动任何文件。覆盖确认、预览确认与宿主写入审批分别独立进行。受管模式通过 `confirm_overwrite` 提交确认结果。

## Step 1 输入用户的 MBTI

直接请用户输入自己的 4 位 MBTI 类型代码（例如 `INTJ`、`ENFP`），不展示 16 选项菜单。

受管模式通过 `set_human_mbti` 提交校验后的 4 位代码，由工具从 `assets/mbti/mbti-index.json` 的确定性反查表计算推荐搭档类型与理由。只使用本轮输入，不读取旧人格作为来源。

## Step 2 选择人物性别

仅提供 2 个简洁选项：
- `Male`（男）
- `Female`（女）

受管模式通过 `set_gender` 记录选择并进入 Step 3。

## Step 3/4 搭档 MBTI 推荐与动态取名

合并呈现两件事：
1. **确定性搭档推荐**：基于 `human_mbti` 展示推荐的 `persona_mbti` 及简洁理由。
2. **3 个动态英文候选名**：严格匹配已选性别与目标 MBTI 气质，每个名字附简短文化联想或氛围提示；自动排除重建前的旧人物姓名及本轮已拒绝的名字（`rejected_names`）。

同时用一句话说明用户可直接：
- 选其中一个候选名；
- 要求换一批（记录已拒绝名字并重新生成 3 个，通过 `set_name` 仅传 `rejected_names`）；
- 直接输入自定义中文名或英文名（通过 `set_name` 提交 `persona_name`）；
- 直接回复另一个 4 位 MBTI 代码覆盖推荐搭档类型（通过 `set_partner_mbti` 更新后重新生成匹配的候选名）。

手选覆盖搭档类型后，后续起草只使用最终确认的类型资料，不沿用原推荐理由。

## Step 5 输入人物年龄

直接请用户输入 `16–99` 之间的整数年龄，不展示年龄段菜单。受管模式通过 `set_age` 记录。

年龄直接驱动后续起草的生活阶段（`life_stage`）、生活密度、作息节奏、外貌成熟度与活动半径（`<= 22` 默认校园/学生语境）。

## Step 6 采集完整 5 维交互偏好

采集完整 5 维 `support_reception_mode`。重建模式下若检测到已有合法的完整 5 维偏好，先简明展示摘要并提供三选一：**A. 一键沿用已有 5 维偏好**（`reuse_saved: true`）/ **B. 修改某项** / **C. 重新逐项选择**；若只检测到部分已有维度（1–4 项），先展示已保留项并提供二选一：**A. 沿用已有项并仅补齐剩余缺失维度**（`reuse_saved: true`）/ **B. 重新逐项选择全部 5 项**。

逐项采集时，每轮只问 1 个维度，每题严格给出 3 个简洁选项，按 `SUPPORT_MODE_ORDER` 顺序推进（通过 `set_support_mode` 提交 `support_field` + `support_value`；若用户明确要求跳过剩余项，传 `skip_remaining: true`）。只有实际确认的选项写入 `USER.md` 的 [Support reception mode 区块](../../docs/protocols/interaction-preferences/v1/openclaw.md)。

| 顺序 | 字段 | 选项 1 | 选项 2 | 选项 3 |
| --- | --- | --- | --- | --- |
| 1 | `expressiveness` | `low` | `medium` | `high` |
| 2 | `pacing` | `slow` | `medium` | `fast` |
| 3 | `closeness_preference` | `reserved` | `respectful` | `proactive` |
| 4 | `emotional_intensity_tolerance` | `low` | `medium` | `high` |
| 5 | `first_need_when_distressed` | `emotion_first` | `clarity_first` | `mixed` |

## Step 7 核对用户资料与可选备注

1. 若工作区已有 `USER.md`，先展示将被保留的现有字段摘要（姓名、称呼、代词、时区）以及已有 `Notes`（明确告知会自动保留，不会被清空）。
2. 补齐缺失的 `call_them`（怎么称呼你）与 `pronouns`（代词）。缺失代词时**必须显式询问**；若用户希望留空，记录 `pronouns_asked: true`。
3. 追加 1 个**明确可跳过**的开放问题：询问是否有希望长期记住的稳定习惯、忌讳、敏感点或相处边界（写入 `Notes`；跳过则记录 `notes_asked: true`）。

受管模式通过 `set_user_facts` 提交。不虚构未提供的时区或个人资料。

## Step 8 自然视角预览、确认与提交

以**搭档行为视角**呈现简明预览：
- 人物基本信息：姓名、性别、年龄、最终 MBTI（及与用户 MBTI 的匹配关系）；
- 用户侧将保存的信息：实际沿用或新设的称呼、代词、时区及备注保留状态；
- 5 维交互偏好的自然行为摘要：翻译成“对方会怎样回应你”，**禁止**把用户侧原始选项文案原样粘贴到预览中。

请用户选择：
- **确认开始生成**（`confirm_preview` 传 `confirmed: true`）：锁定本轮程序化抽样，触发 5 阶段起草；
- **取消**（`confirmed: false`）：清除访谈，不改动文件；
- **返回修改某一步**（`jump_to_step: 2 | 3 | 5 | 6 | 7`）：直接跳回对应步骤调整，无需从头再来。

未确认前不抽样、不起草、不写入。确认后按[起草规范](drafting-spec.md)完成 5 阶段推导：
- **受管模式**：可选先调用 `persona_interview_advance({ action: "preflight", draft: { profile, projections: { soul, memory, identity, user } } })` 预检五份草稿，再一次性调用 `persona_commit_initialization` 或 `persona_rebuild_managed_profile` 传入 `{ profile, projections: { soul, memory, identity, user } }`，等待宿主一次性审批落盘。
- **独立模式**：完成本地自检后按覆盖边界写入目标文件。

## 写入完成后的固定提示

仅在工具返回 `ok: true`（或独立模式全部文件写入并自检通过）后结束本轮，回复须满足：
1. 用一句简洁的话确认人物初始化/重建已完成；
2. 若返回包含外观或视觉一致性提醒（例如保留的旧 `Avatar` 与新设定可能存在差异），用一句话转达提醒；
3. 紧接着用 **1–2 句自然、贴合新人物性格的开场白**与用户打招呼。

禁止事项：
- 不列出 5 份文件路径，不报版本号或内部字段名；
- 不说“有什么需要随时叫我就好”“很高兴为你服务”等客服套话；
- 忽略同一聊天记录中旧人格的历史语气与人设。
