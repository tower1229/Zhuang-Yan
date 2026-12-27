# 庄颜开发计划 · 五项偏好与普通对话

[总览](README.md) · [协议 P1](protocol.md) · [Her 计划](her.md) · [联合验收](acceptance.md)

**独立交付目标**　只安装庄颜，完成一次初始化后，五项偏好能稳定影响普通对话的回应方式。替换偏好无需重建人物。第三方可以直接使用标准偏好区块。所有路径相对于庄颜仓库。

**依赖**　Z0 可先做。P1 样例定版后依次合入 Z1、Z2、Z3。Z4 负责单仓验收和向独立联调作业提供候选包。无 Her 安装要求。

## Z0　确认注入范围和现有行为

- 在 `scripts/integration/host_probe.mjs`、`scripts/integration/gateway_cases.mjs` 和 `tests/persona-interview-and-runtime.test.mjs` 建立基线。覆盖受管私聊、群聊、跨会话、自动任务、未受管工作区、活动采访和关闭注入。
- 对照锁定版本 OpenClaw 的 `PluginHookAgentContext`。验证 `memoryAudience`、Agent 与工作区绑定、当前输入来源等信号在这些路径上的可用性。优先使用宿主确认的 `owner-private` 范围。不得单靠触发词、会话名或 `trigger` 推断身份。
- 验收证据为一张“场景、可信信号、允许读取、允许注入”表，记录信号是否存在，勿保留标识值。至少证明一个正常受管私聊场景能够安全使用，其他场景证据不足则跳过本功能。若正向路径也不能证明，Z3 暂不放行，不能用全部跳过的测试代替。

## Z1　收敛读取逻辑，保留严格写入

| 改造点 | 开发任务 | 验收 |
| --- | --- | --- |
| `src/contracts/support_reception.ts` | 保留五项枚举和采访顺序。新增一个纯解析入口，返回已知合法字段、区块状态和脱敏诊断。静态检查其字段域与 P1 Schema 一致 | C01–C08 中适用的解析用例通过。部分字段可读，重复值无先后覆盖 |
| `src/quality/draft_consistency.ts` | 替换分散的偏好区块匹配。初始化与重建要求唯一完整区块，逐项核对采访锁定值。保留原有身份卡一致性及亲近偏好投影 | 缺项、重复、非法、与采访冲突均在写前拒绝。合法草稿可省略 PROFILE 中的亲近字段，由程序补齐 |
| `src/interview/interview_prompts.ts`、`src/runtime/persona_lifecycle_service.ts` | 统一 Step 7 已获授权的缺口检查和旧档案 adopt 使用的偏好定位。保持原有读取时机和只读范围，禁止全文搜索命中备注中的同名字段 | 旧版只有一个合法亲近字段仍可导入。未授权的初始化不能提前读取旧偏好 |
| `src/profile/workspace_files.ts` 与工作区解析入口 | 在授权后安全读取限定文件。把文件缺失、无区块、不可读及越界区分开。新逻辑不改变其他文件写入和恢复流程 | 不可读或用户范围失配时保留原有非偏好功能，不记录原文、不回写 |

建议新增 `tests/interaction-preferences.test.mjs`，并扩展 `tests/persona-quality-gate.test.mjs`、`tests/persona-preflight.test.mjs` 与现有采访测试。无需引入运行时 JSON Schema 依赖。

## Z2　同一份规则服务起草和回复

新增一个纯函数 `buildInteractionGuidance(preferences)`。建议放在 `src/contracts/interaction_guidance.ts`。固定字段次序，每个枚举值对应一条可执行规则，缺项不输出。函数不读取档案、MBTI、城市或历史，不调用模型、随机源或时钟。模型负责用自己的口吻表达。

| 字段 | 规则需要回答的问题 | 单字段对照 |
| --- | --- | --- |
| 外显程度 | 怎样让用户感受到关心 | 指出一个具体细节 ↔ 直接说出欣赏 |
| 推进节奏 | 何时转向建议 | 等待准备信号 ↔ 尽快给出关键下一步 |
| 亲近偏好 | 遇到退缩时如何把握距离 | 停止追问 ↔ 允许一次低压力邀请，拒绝后停止 |
| 情绪上限 | 表达能有多强烈 | 平静直白 ↔ 可随情境明显共鸣 |
| 首要需求 | 新困扰的第一步是什么 | 先回应感受 ↔ 先厘清事实，混合模式兼顾两者 |

1. 在 `src/interview/drafting.ts` 的 `draftingBrief` 内给 MEMORY 起草提供规则。工具返回与 Step 8 引导共用该入口。USER 继续写原枚举。SOUL、IDENTITY、人物抽样与 PROFILE 人物事实不依赖接收偏好，保留 PROFILE 的单字段兼容投影。
2. 调整 `src/quality/quality_gate.ts` 和 `src/quality/model_review.ts` 的可选审校。已启用时在原请求内带入规则和必要的 MEMORY 支持段，检查明确冲突、越界许可和重复安慰，不传完整 USER。预检保持确定性、零模型、零写入。审校不可用时沿用已有降级提示，不声称已完成语义审校。
3. 穷举 243 组输入，每组重复生成并逐维断言。固定人物样例，检验修改单字段只改变对应规则及必要的交叉约束。交叉重点为高外显加低刺激、高外显加保留空间、快速加情绪优先、慢速加清晰优先。断言规则与起草输入，不要求两次模型自由文本逐字相同。

## Z3　仅在适用的普通对话中加载

完成受管初始化即启用逐轮偏好，已有受管档案按相同规则处理。沿用 `enablePromptInjection`，允许通过 `enableInteractionPreferences: false` 单独关闭。普通路径由 `before_prompt_build` 追加有当轮边界的规则。若环境已启用 `before_model_request`，使用原有请求路径。两者互斥，不改宿主权限。

1. 先走既有采访和明确初始化分支。未受管、投影未完成、作用域不可信、群聊、跨会话及自动问候不追加本轮偏好。每条跳过分支单独验证原有功能。
2. 符合条件时按需读一次当前用户区块，使用 Z2 生成规则。读取失败只跳过偏好片段，已有授权提醒和演化增量必须保留。手改 USER 后下一次合格对话生效，不依赖 revision，禁止后台重写 MEMORY。
3. 在规则中说明当前偏好优先于旧 MEMORY 同维度默认值，当前明确诉求优先于长期偏好。已回应过同一困扰时接着最新诉求推进。普通执行任务直接处理任务，避免无关安慰。每次至多一个指导片段，不添加每轮分类模型调用。

## Z4　文档、验收和回滚

- 同步 `README.md`、`README_ZH.md`、`references/protocols/drafting-spec.md`、`references/runtime-context/template-pack.md`、`docs/persona-skill-design.md`、`docs/persona-initialization-evaluation.md` 与 CHANGELOG。纠正“偏好直接改写人物性格”的旧描述。区分受管插件的运行时能力与独立 Skill 的文件指导。
- 运行 `npm run verify` 和 `npm run test:integration`。要求零失败、零跳过。参见[贡献指南](../../CONTRIBUTING.md)。验证发布包包含正式协议材料，不含 Her 运行依赖。交付 C 系列、Z 系列结果及 J01、J04、J05、J08、J09 的适用证据。
- 发生回归时回退庄颜候选版本并保留 USER、现有人格、审批及恢复状态。不要触发重建。设置 `config.enableInteractionPreferences: false` 并重启即可停用逐轮规则，同时保留采访及演化提示。
