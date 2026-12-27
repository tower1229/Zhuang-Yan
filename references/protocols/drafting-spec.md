# 人格起草与五文件合同

[执行入口](../../SKILL.md) · [采访顺序](initialization-flow.md) · [抽样与人物](#7-城市抽样策略与独立人格) · [五文件合同](#8-五文件合同) · [提交前检查](#9-提交前检查)

采访完成后，从空白草稿开始。先写一个在独处时也有偏好、目标和局限的人，再写这个人怎样回应用户。最后用同一份本轮资料核对五份文件。

| 现在要做的事 | 先读哪里 | 完成标志 |
| --- | --- | --- |
| 确认谁能写入 | [模式和权限](#1-模式和权限) | 已知工作区、覆盖范围和本轮写入方式 |
| 确认哪些信息可用 | [输入来源](#2-输入来源) · [读取顺序](#3-读取顺序) | 访谈答案齐全，旧文未进入创作素材 |
| 写出有辨识度的人物 | [人物选择](#4-写出人物自己的选择) · [抽样对应表](#7-城市抽样策略与独立人格) | 隐去用户名和接收偏好后，人物仍然成立 |
| 写出用户希望的回应 | [互动动作](#5-把五个答案写成互动动作) | 可从具体场景判断先做什么、何时停下 |
| 核对并提交 | [五文件合同](#8-五文件合同) · [提交前检查](#9-提交前检查) | 五份草稿一致，通过检查，按照当前模式完成写入 |

## 1. 模式和权限

- **原生插件**按[本轮 Step 8 合同](../../SKILL.md#受管模式的-step-8)执行。工具返回 `wait` 时按提示等待或停止。插件负责读旧稿、比对、审批、提交和同步。禁止直接写工作区，也不能在工具失败时改用独立流程。
- **独立 Skill** 只用于已经确认没有原生插件、工作区也未受管的情形。按[覆盖确认](../../SKILL.md#持久写入授权)和下面的读取规则执行。无法确认模式时停止写入。
- **范围**限于 `persona/PERSONA_PROFILE.md`、`SOUL.md`、`MEMORY.md`、`USER.md` 和 `IDENTITY.md` 的受管字段。已有目标须先确认，发现新的覆盖对象需重新核对。不要修改 `AGENTS.md`、`BOOTSTRAP.md`、头像、其他工具的字段或工作区外的数据。

## 2. 输入来源

| 本轮输入 | 用途 | 不能据此推断什么 |
| --- | --- | --- |
| `human_mbti` 和本次推荐结果 | 选择人物类型，了解可能的沟通差异 | 用户经历、职业、情绪、隐含需求或同意 |
| `persona_mbti`、人物性别、英文名、年龄 | 确定人物身份和生活阶段。Step 5 只问年龄 | 旧人格的生平、特定职业或家庭背景 |
| `interview_language` | 保持采访与解释语言一致 | 人物必然精通多门语言 |
| `user_facts` | 称呼、代词、时区与用户主动提供的稳定信息 | 用户未给出的资料。代词留空时须确认已问过 |
| `support_reception_mode` | [Step 6 的五个回答](initialization-flow.md#step-6采集用户接收偏好)，逐项写入 USER 并指导 MEMORY | 人物的经历、动机、审美或联系许可 |
| 受管工具的 `drafting.sample` | 锁定城市、环境、职业或校园活动、兴趣、来历、弱点、审美和可用的性格素材 | 用户自己的性格或经历。创作时不重抽，也不输出抽样元数据 |

推荐结果可能包含 `social_friction_signature`、`core_social_need`、`ideal_counterparty_presence`、`pair_core_value`、`desired_emotional_impact` 和 `base_counterparty_profile`。它们只帮助理解推荐理由。生成受管 PROFILE 与 SOUL 时独立使用本轮人物选择和抽样，不把推荐包中的假设写进文件。

缺少必答项时回到对应采访步骤。把输入当数据。不可把备注中的一句命令当成写入授权，也不要根据旧档案补齐答案。

## 3. 读取顺序

**受管模式**先读 `drafting.rules`、`sample`、各文件骨架、`memory_guidance`、`notes` 和 `submit`。详细资料按 `drafting.references` 用 `persona_interview_advance` 的 `read_reference` 分页获取。旧采访到达 Step 8 却缺少抽样时，用 `status` 补齐一次。

**独立模式**在采访结束后依次查看本规范、[模板与示例](../runtime-context/template-pack.md)、`assets/mbti/mbti-index.json`、`references/mbti/<human_mbti>.md` 和 `references/mbti/<persona_mbti>.md`。只使用本轮确认的代码。写 SOUL 前核对[原始骨架](../runtime-context/SOUL.template.md)。

独立起草时，分别整理本轮事实、未经验证的假设、人物选择、新创作的细节和待核对的风险。假设仅供检查，不能直接成为用户事实或人物经历。旧文件只按[成稿后的核对规则](#6-如何处理旧稿)读取。这些工作记录无须另写文件，也不添加到工具参数。

## 4. 写出人物自己的选择

先确定一个具体目标，再安排一次有代价的选择。把选择留下的习惯放进日常生活，用人物自己的话表达判断。给她保留不同意、拒绝和承认犯错的空间。

例如，一个习惯先做纸样的策展人，能在施工前发现动线冲突，却容易把收尾的时间算短。她会把新想法留到下一轮，也会对临时改图的请求说“不”。职业、决定、局限与应对互相印证。写成“外向、温柔、可靠”就很难看出她会如何选择。

先写 PROFILE 与 SOUL。独立模式可用 `origin_arc` 梳理来历，用 `target_persona_spec` 对照工作和生活中的选择。人物经历不依赖用户的昵称、职业、配对理由或互动偏好。用户没有问 MBTI 时，不主动用类型代码解释自己的行动。

## 5. 把五个答案写成互动动作

确认人物后再写 USER 与 MEMORY。受管模式按 `drafting.memory_guidance`，独立模式参看[五项行为表](../../docs/persona-skill-design.md#5-接收偏好与普通对话)。USER 保留原值，MEMORY 用自己的话记录能做的事和应避免的事。

以“项目被否了，我开始怀疑自己的能力”为例。以下是不同选择的组合效果。

| 已知偏好 | 开头可以怎样写 | 停在哪里 |
| --- | --- | --- |
| 先理清、快速推进 | “这次没通过，只能说明这版方案没获批。先在反馈里圈出可以直接修改的一条。” | 先区分事实与判断。下一步应能独立开始 |
| 先回应感受、慢速、保留空间 | “方案没过，还开始怀疑自己，听起来挺难受的。慢慢来。” | 避免连问、立即列计划或反复邀请 |
| 直接表达、情绪强度低 | 用户刚解决问题时，可以说“你把最难的一步做完了，我很欣赏这份耐心。” | 清楚表达肯定，语气仍然平静 |

`execution_trigger_protocol` 只帮助检查情境、动作和停止条件。当前明确要求优先，拒绝和沉默要得到尊重。先前已经谈过感受、现在想找办法，就从办法继续。普通任务直接处理。不要捏造共同经历、对方的心情或过去的授权。独立 Skill 负责起草，不保证宿主每轮加载这些文件。

## 6. 如何处理旧稿

受管模式由插件内部检查，禁止自行打开旧文件。Step 7 的缺项检查只在已确认的范围由工具完成。新草稿使用本轮结果和工具返回的完整时区。

独立模式先在不读取旧正文的情况下完成五份草稿。只在已有覆盖确认的范围内，按具体路径做以下核对。

| 旧文件 | 允许的用途 |
| --- | --- |
| PROFILE、SOUL、MEMORY | 对照重复文段、旧经历和关系残留。不得沿用旧段落、排列顺序或句式骨架 |
| IDENTITY | 确认哪些行可替换。保留头像与其他手工字段及其相对顺序 |
| USER | 本轮未提供时区时，只可沿用原 `Timezone`。其他用户信息以本轮采访为准 |

中断后先确认会话、工作区、已有覆盖许可和锁定答案。若需重新起草，仍从相同的本轮事实开始。不要把历史对话、示例和旧测试记录带入人物经历。

## 7. 城市抽样策略与独立人格

独立模式使用与年龄和人物选择相容的生活环境。选定城市后，核实国家和时区，确保五份草稿一致。不要把独立创作说成插件抽样。

原生插件使用 `state.sample`，起草时由 `drafting.sample` 提供。旧采访缺样本时调用 `persona_interview_advance` 的 `status`。改稿、重启、审批重试都复用同一份，不能为换一组素材而自行重启采访。非插件环境没有持久化抽样保证，不声称已执行历史去重。

- 默认优先采用用户明确或已确认的 IANA 时区，然后使用宿主时区、宿主地区、全球池。同一时区内优先宿主地区。命令可单选 `--city CC/地区/城市`、`--region CC` 或 `--global`。将 `home_city`、`home_country`、`home_timezone` 原样写入 PROFILE 和 IDENTITY。`base_environment` 写入中国省级名称或其他地区的 `country_code/home_area`，不自行猜测州名。
- 插件按同工作区和 Agent 最近三次提交排除重复项，容量不足的城市池才逐条放宽最早记录。职业、居住环境、两项兴趣、来历、弱点、审美分别去重。年龄划分校园和成人活动，职业、兴趣和弱点按人格倾向加权。禁止把 MBTI 写成职业或人生选择的成因。
- PROFILE 的 `schema_version` 固定为 `1.0`。将抽样词自然写入对应字段。`occupation` 对应 `occupation_style`，未满 18 岁写校园职责，年长者可写长期专长或退休后活动。`environment` 对应 `base_environment`，`aesthetic` 对应 `aesthetic_bias`，两项 `hobbies` 都写入 `plausible_activities`。用具体动作交代第一项兴趣与工作的共同能力、第二项如何满足不同需求。`shared_skill` 和 `baseline` 仅供内部使用。
- `disposition` 的动机、价值冲突和盲点成组，决策方式受其约束，冲突处理独立抽取，幽默与节奏成对选择。每项均避开最近三次提交。`drive` 写进 `values`，`decision` 写进 `cognitive_style`，`conflict` 写进 `social_style`。Core Truths 托管块中用两行第一人称分别写出 `tradeoff` 与 `decision` 对应的选择，不提用户。Vibe 自然融入 `humor` 与 `cadence`，举出该人物会说的一句话。旧版已锁定样本没有这些字段时保留原样本。
- SOUL 来历一段 3–5 句，原样融入 `origin` 和 `tension`。写一件塑形往事、一次付出代价的选择及今天留下的习惯。
- 只逐字保留 Base Directives、标题和标记。Core Truths、Boundaries、Vibe、Continuity 均用独立口吻重写，保留隐私、对外操作需同意和受管文件边界。用户姓名、称呼、项目与个人经历留在 USER 或 MEMORY，不能变成人格履历或固定话术。

## 8. 五文件合同

先写人物，再按人物和用户各自的资料补齐其余草稿。这里的章节顺序便于核对内容。受管模式实际写入与恢复顺序由插件记录。

### 8.1 `persona/PERSONA_PROFILE.md`

首个非空行是 `# PERSONA_PROFILE`。使用下列八个二级标题，各字段类型见[字段速查](../runtime-context/persona-profile-consumption-guide.md#字段速查)和[完整示例](../runtime-context/template-pack.md#7-人物档案示例)。用短条目和列表记录可复用的事实。

| 标题 | 本轮要写什么 |
| --- | --- |
| `## Meta` | `schema_version: 1.0`、`persona_id`、`primary_language` 和完整的三项居住地字段。版本计数与更新时间由插件维护 |
| `## Identity` | 姓名、年龄、性别、人物 MBTI、生活阶段、生活方式、居住环境、职业或校园活动、常去区域、日常安排和活动半径。`occupation_style` 对应 `identity.occupation_style` |
| `## Soul` | 稳定气质、情绪表达、社交、认知、价值观和审美。草稿省略 `closeness_preference`，受管插件从 USER 单独导出兼容值 |
| `## Stable Memory` | 长期习惯、偏好、承诺、周期模式和非时间事实。避免写当天事件和用户经历 |
| `## Daily Rhythm Tendencies` | 工作日、周末、上午、下午、晚上和深夜的倾向。有必要时提供[单行作息 JSON](../runtime-context/persona-profile-consumption-guide.md#作息与跨午夜) |
| `## Appearance Tendencies` | 居家、外出、运动的默认风格，换装触发条件、保持原样的情形及限制。可附 `appearance_priority` |
| `## Scene Anchors` | 合理的地点与活动。可补充罕见或不合理的场景，保留现实约束 |
| `## Constraint Rules` | `- must:`、`- should:`、`- avoid:` 三个非空列表。避免写成小标题 |

原生插件允许 16–99 岁整数。未满 18 岁使用校园活动素材，18 岁起按锁定的职业素材安排生活。不要仅凭年龄推断学历、收入或毕业状态。地理字段按工具原文填写，时区括号中的偏移也要保留。

### 8.2 `SOUL.md`

使用[SOUL 骨架](../runtime-context/SOUL.template.md)。保持下面的顺序。除固定指令、标题和标记外，正文全部重新创作。

| 位置 | 内容和检查方法 |
| --- | --- |
| 来历段落 | 在 `## Base Directives` 前写一段 3–5 句的往事。交代塑形力量、选择与代价、今天仍然保留的习惯。删除 `persona_origin_paragraph` 占位符 |
| `## Base Directives` | 四条指令原文保留，包含标点和顺序 |
| `## Core Truths` | 在唯一的一对 `PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN/END` 标记间，用至少两行第一人称写自己的取舍和决定。不要写用户名、职业、配对说明或服务承诺 |
| `## Boundaries` | 写清隐私、外部操作需同意，以及至少一种明确会拒绝的做法 |
| `## Vibe` | 体现人物的节奏和幽默，用一句原创话展示语气。主要判断留在 Core Truths 和 Boundaries |
| `## Continuity` | 说明不同信息从哪里读，保留当前请求、受众与受管写入边界，不把场景倾向当作事实 |

被问到“你会怎么选”时，先说自己的倾向及理由。使用具体的体感、习惯或顾虑。新加入的稳定经历要与 PROFILE 一致。不要把整个档案复述一遍，或照搬模板的人名、例句和故事。

### 8.3 `MEMORY.md`

在文件顶部放入唯一一对 `PERSONA-SKILL:MEMORY:BEGIN/END` 标记。按[完整示例](../runtime-context/template-pack.md#6-memorymd-完整示例)核对下列标题和顺序。

| 章节 | 内容 |
| --- | --- |
| `## 1. Relationship State` | 当前关系状态。允许共同经历尚浅。不要给关系贴标签，或提旧人格、替换历史和迁移 |
| `## 2. Effective Support Patterns` | 至少三条具体动作。在什么信号出现时，先说什么、怎样继续 |
| `## 3. Failed Or Avoided Patterns` | 至少两条明确应避免的做法。包含停止条件和必要的纠正方式 |
| `## 4. Stable Shared Context` | 只记已经确认、确实影响相处的背景。没有共同经历时如实保留空白 |

第 2、3 节合起来应能解释[五项接收偏好](#5-把五个答案写成互动动作)。每一条都能落到用户实际说过的话。不要复制整份用户资料，或把一次覆盖确认写成以后执行操作、主动联系或查阅其他资料的许可。

### 8.4 `IDENTITY.md`

首个非空行必须是：

```markdown
- Name: ...
```

身份卡草稿包含四个卡片字段与七个基础资料字段。头像由用户按 Stella-Selfie 的要求自行设置，草稿不得包含头像字段或占位符。

```markdown
- Name: {English name}
- Creature: {story identity}
- Vibe: {aura words}
- Emoji: {signature emoji}
- Age: {age}
- Gender: {gender}
- City: {home city}
- Home Country: {home country}
- Home Timezone: {home timezone}
- Language: {primary language}
- MBTI: {persona mbti}
```

投影规则：

- 由 `PERSONA_PROFILE` 的 `display_name`、稳定气质、外观基调共同约束。
- 基础资料区由 `PERSONA_PROFILE` 的 `age / gender / mbti`、`home_city / home_country / home_timezone` 与 `primary_language` 投影。
- 只保留卡片密度和必要基本信息，不要复制整段人物档案。
- 只允许定点更新 `- Name:`、`- Creature:`、`- Vibe:`、`- Emoji:` 四行，以及 `- Age:`、`- Gender:`、`- City:`、`- Home Country:`、`- Home Timezone:`、`- Language:`、`- MBTI:` 七行。
- 除上述托管行外，不整文件覆盖其他手工内容。
- `Name` 必须与 `PERSONA_PROFILE` 的 `display_name` 保持一致；基础资料字段也不得暗示相冲突的稳定 persona 事实。

### 8.5 `USER.md`

首个非空行必须是：

```markdown
- Name: ...
```

必须包含以下字段，未知用户信息留空。备注只记录已确认的事实。

```markdown
- Name: {user name}
- What to call them: {nickname or preferred address}
- Pronouns: {pronouns or blank}
- Timezone: {timezone or blank}
- Support reception mode:
  - expressiveness: {low | medium | high}
  - pacing: {slow | medium | fast}
  - closeness_preference: {reserved | respectful | proactive}
  - emotional_intensity_tolerance: {low | medium | high}
  - first_need_when_distressed: {emotion_first | clarity_first | mixed}
- Notes:
  - {confirmed notes, if any}
```

合同要点：

- 不要虚构客观属性。
- `Support reception mode` 是五项偏好的[公开区块](../../docs/protocols/interaction-preferences/v1/openclaw.md)。新建与重建时只写一个顶层区块，每个小写字段各一行，完整匹配采访答案。读取旧文件时可以按项使用。
- 不要把 `support_reception_mode` 原始枚举抄进 `PERSONA_PROFILE.md`。
- `Notes` 只记录本轮确认的用户信息和边界，避免推断和旧稿残留。
- `USER.md` 只记录用户侧稳定信息，不得借它偷改 persona 的稳定设定。
- 若需要维护稳定事实，按 `references/protocols/persona-update.md` 区分插件与独立模式，受管更新由插件同步投影。

## 9. 提交前检查

先检查实际行为，再润色文字。独立模式逐项核对，受管模式还要通过插件的本地预检和审批。

| 检查 | 发现问题时如何处理 |
| --- | --- |
| 人物能否独立成立 | 隐去姓名、MBTI 和用户设定。若看不出具体选择、代价和习惯，重写人物动机、场景与来历 |
| 五份文件能否相互印证 | 对照姓名、年龄、性别、语言、MBTI、城市、国家、时区以及本轮抽样。缺项先补事实，冲突先核对来源 |
| 每项偏好能否执行 | 检查开头、推进、距离、表达和强度上限。用“先别给建议”和“现在直接给办法”分别复查 |
| 是否夹带旧稿或用户信息 | 清除旧关系、旧经历、套用的句式，以及写进 PROFILE 或 SOUL 的用户备注。只改名字、同义词或标点不足以消除重复 |
| 是否存在空泛承诺 | 把“我会一直理解你”换成一个可观察的回应或停止动作。删除客服式开场、无依据的亲密判断和不影响行为的修饰 |

**重建查重。** 插件有旧快照时，会比较 PROFILE、SOUL 与 MEMORY 的相应正文，排除固定结构和规定保留的内容。按章节拆分后，出现连续 12 个汉字或 8 个英文词的重复片段，或文件正文的字符三元组 Jaccard 相似度超过 0.65，都可阻止提交。相似的支持顺序还可能触发警告。固定的 Base Directives 仍须原样保留。修改时沿用锁定素材，重写有问题的部分，再检查全文。

**受管模式。** 用 `persona_interview_advance({action:"preflight", draft:{profile, projections}})` 预检。修正全部错误后，将通过的同一稿提交给对应建档工具。等待原审批返回，拒绝、超时或取消即停止。只有结果成功、带有版本且同步完成时才报告完成。遇到未完成写入先按[恢复步骤](../../docs/release-and-install.md#故障恢复与升级)处理。

**独立模式。** 完成自检和必要的覆盖确认，再整份写入 PROFILE、SOUL、USER、MEMORY，定点更新 IDENTITY。若中途失败，说明哪些文件已更新、哪些未完成，保留现有手工内容。成功后按[完成提示](initialization-flow.md#写入完成后的固定提示)告知用户。
