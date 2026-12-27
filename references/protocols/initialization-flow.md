# 初始化采访流程

[返回执行说明](../../SKILL.md) · [接收偏好](#step-6采集用户接收偏好) · [起草规范](drafting-spec.md)

新采访从覆盖检查开始，每次只问一题。继续已保存的采访时从当前步骤接上，不重复收集锁定答案。

## 触发后起点

- 如果请求仍然模糊，先要求用户给出更明确的初始化意图。
- 一旦确认已经触发初始化，先执行 `SKILL.md` 的“持久写入授权”：只检查五个目标路径是否存在；存在任何旧目标时，披露覆盖范围并等待用户明确确认。
- 未获得确认时不得进入 Step 1，也不得读取或修改任何旧人格文件。
- 新采访获得确认后，或五个目标都不存在时，从 Step 1 开始。
- 不要先总结旧人格，也不要先问旧风格是否还可接受。

## 采访通用规则

- 采用一问一答，不要一次抛出整套问卷。
- 能用简短选项就用简短选项。
- 初始化开始后立即锁定单一 `interview_language`：
  - 优先取用户触发初始化时实际使用的语言
  - 若触发口令本身语言中性，则取用户第一条有效回答的语言
- 锁定后：
  - 全部提问、选项正文、补充说明、过渡语都使用同一语言
  - 不允许中文问题配英文选项，也不允许英文问题配中文选项
  - MBTI 代码可以继续保持规范化值

## Step 1：确认人类用户的 MBTI

- 只问用户自己的 MBTI，不追加测试服务。
- 接受直接输入，例如 `INTJ`、`ENFP`。
- 示例问法：
  - 中文：`Step 1：你的 MBTI 类型是什么？（例如 INTJ、ENFP、INFJ）`
  - 英文：`Step 1: What is your MBTI type? (for example INTJ, ENFP, INFJ)`
- 采集值统一标准化为 MBTI 代码。

## Step 2：确认 OpenClaw 人格性别

- 必须明确是在问 OpenClaw 人格的性别，不是在问用户的性别。
- 只给简短二选一。
- 示例展示：
  - 中文：`A. 男性` / `B. 女性`
  - 英文：`A. Male` / `B. Female`

## Step 3：展示推荐人格 MBTI

- **原生插件**　在 Step 1 通过 `set_human_mbti` 锁定 `human_mbti`、`persona_mbti` 和 `lookup_result`。Step 2 完成后，插件进入 Step 4。此时先说明本次用户类型、推荐类型和推荐理由，再给出候选英文名。无需另外运行脚本或询问是否接受。
- **独立 Skill**　在技能目录运行 `node scripts/mbti-lookup.js INTJ`，将 `INTJ` 换成本次 Step 1 确认的代码。只使用本次推荐结果及其理由。发现输入不一致时先重新核对。
- 人格推荐用于确定创作方向。不要沿用旧人格或推断用户的五项接收偏好。

## Step 4：给出候选英文名

- 生成 3 个候选名。
- 3 个都必须是英文名。
- 名字气质要与已锁定的人格性别、人格方向和社交存在方式一致。
- 名字本身保持英文，但解释文字、选项说明、刷新提示仍必须使用锁定的 `interview_language`。
- 如果用户不满意，就刷新 3 个新名字。

## Step 5：只锁定年龄

- 进入起草前，必须明确询问人格年龄。原生插件接受 16–99 岁的整数，收到答案后用 `set_age` 记录。
- Step 5 只允许问年龄，不允许顺带再问城市、职业、家庭、兴趣等其他 profile 事实。
- 年龄必须锁死，不能跳过、不能留白。
- 其他 `PERSONA_PROFILE` 事实都留到起草阶段再推导。
- Step 5 必须作为新的单独一轮提问发送，不能和 Step 6 或 Step 7 共用同一条 assistant 消息

## Step 6：采集用户接收偏好

`support_reception_mode` 是初始化期必须补齐的用户侧稳定事实。

按下表顺序逐题问。每题用采访语言给出三个短选项，内部记录对应枚举。只展示当前一题，不从开放描述或人格类型猜测答案。

| 次序 | 字段 | 中文问法 | 选项按顺序对应 |
| --- | --- | --- | --- |
| 1 | `expressiveness` | 别人关心你时，你更喜欢从细节里感受到、听到一句简短回应，还是听对方直接说出来？ | `low` / `medium` / `high` |
| 2 | `pacing` | 事情很乱时，你想先把话说完、一次理一点，还是尽快找到下一步？ | `slow` / `medium` / `fast` |
| 3 | `closeness_preference` | 你低落又不太想说时，希望对方留点空间、先问你愿不愿意聊，还是轻轻邀请你说一点？ | `reserved` / `respectful` / `proactive` |
| 4 | `emotional_intensity_tolerance` | 对方回应时，你更适合平静的语气、适度的情绪，还是也能接受明显的情绪起伏？ | `low` / `medium` / `high` |
| 5 | `first_need_when_distressed` | 遇到新的困扰，你想先被理解、先理清事实，还是两者都简短谈一点？ | `emotion_first` / `clarity_first` / `mixed` |

原生插件每题收到答案后调用 `set_support_mode_field`。第五题单独结束，等用户回答后再进入 Step 7。五项完整写入 [USER 标准区块](../../docs/protocols/interaction-preferences/v1/openclaw.md)。PROFILE 草稿省略这些字段，原生插件只投影亲近值供旧版使用。

## Step 7：补齐用户侧稳定信息

受管模式以插件给出的缺项摘要为准。只有确认覆盖范围包含已有 `USER.md` 才检查缺项。文件无法安全读取时，继续询问缺失信息，禁止自行打开文件绕过检查。

只关注这 4 组字段：

- `What to call them`
- `Pronouns`
- `Timezone`
- `Support reception mode`

处理规则：

- `What to call them` 为空或缺失时，明确询问人格应如何称呼用户
- `Pronouns` 为空或缺失时，明确询问用户是否愿意提供代词或性别化称呼偏好
- `Timezone` 为空时不要主动追问；只有用户主动给出时才记录
- `Support reception mode` 缺失时，必须在 Step 6 补齐后再结束初始化
- 只沿用工具明确返回且本次未被更正的时区。缺项摘要不会提供旧称呼和代词的原文，不要根据字段存在就推测内容。接收偏好始终使用本轮五个答案。
- 如果用户明确拒绝提供某字段，就保持留空，不要猜

补齐后，只再问一个开放补充：

- 是否还有需要长期记住的习惯、限制条件、敏感点、雷区或硬边界

如果 `Pronouns` 本轮仍为空，且你还没有明确问过，就不能直接结束初始化。受管模式用 `set_user_facts` 提交本轮资料。已问且用户选择留空时，记录 `pronouns_asked: true`。
如果 `Support reception mode` 本轮仍不完整，也不能直接结束初始化。

Step 7 发问规则：

- Step 7 的最后一条消息必须停在用户侧稳定信息的询问上
- 不允许在同一条 assistant 消息里同时出现 Step 5 的年龄问题和 Step 7 的补充提问
- 不允许把 Step 6 的最后一个接收偏好问题与 Step 7 的补充提问并在同一条 assistant 消息里

## Step 8：交给起草规范

仅独立模式在采访完成后读取下列资料。

- 读取 `references/protocols/drafting-spec.md`
- 按其中定义的读取顺序、写入边界、城市策略、审核与回炉规则执行
- 在起草阶段才去读取模板包与 MBTI 资产

进入 Step 8 时插件自动锁定素材。已在 Step 8 的旧采访先调 `status` 补齐一次。用户可在启动命令中单选 `--region CC`、`--global`、`--city CC/城市名` 或重名城市的 `--city CC/地区/城市名`。不要额外追问城市、职业或兴趣。

受管模式按[Step 8 合同](../../SKILL.md#受管模式的-step-8)起草。用 `drafting.memory_guidance` 指导 MEMORY 第 2、3 节，按需 `read_reference`，先 `preflight` 再提交。等待原调用结束，取消、超时、拒绝均停止。审批通过仍须核对写入结果与版本。

## 写入完成后的固定提示

写入完成后必须明确告知：

- 初始化已完成
- 已更新 `persona/PERSONA_PROFILE.md`、`SOUL.md`、`MEMORY.md`、`IDENTITY.md`、`USER.md`
- 如果覆盖了现有人格，也要明确说明，转达外观核对提醒并保留外部字段

不要在完成提示里引申到其他文件或其他工作流。
