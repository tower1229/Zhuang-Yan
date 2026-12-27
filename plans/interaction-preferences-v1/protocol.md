# Interaction Preferences v1 公开协议计划

[计划总览](README.md) · [庄颜](zhuang-yan.md) · [Her](her.md) · [验收](acceptance.md)

## P1　冻结数据语义与兼容样例

**目标**　任意应用都能为当前用户提供接收偏好。消费者可独立实现任意子集。下文保留设计依据，接入时以[正式规范 1.0.0](../../docs/protocols/interaction-preferences/v1/README.md) 和 [OpenClaw 绑定](../../docs/protocols/interaction-preferences/v1/openclaw.md) 为准。问候倍率、提示词、模型、人格类型与数据库结构由各产品决定。

### 数据模型

完整 JSON 示例

```json
{
  "version": 1,
  "expressiveness": "high",
  "pacing": "fast",
  "closeness_preference": "reserved",
  "emotional_intensity_tolerance": "low",
  "first_need_when_distressed": "clarity_first"
}
```

最小有效示例

```json
{"version": 1, "closeness_preference": "reserved"}
```

| 字段 | 允许值及含义 | 边界 |
| --- | --- | --- |
| `expressiveness` | `low` 以具体行动表达，`medium` 兼顾行动与言语，`high` 明确说出关心或欣赏 | 不决定情绪强度、亲密许可 |
| `pacing` | `slow` 留出回应空间，`medium` 简短过渡，`fast` 尽快推进 | 指话题推进，与语速、投递频率无关 |
| `closeness_preference` | `reserved` 留空间，`respectful` 观察或确认，`proactive` 可主动邀请 | 不授予联系、亲密动作或对外操作权限 |
| `emotional_intensity_tolerance` | `low` 平静，`medium` 适度起伏，`high` 允许明显共鸣 | 是上限。高耐受也可平静表达 |
| `first_need_when_distressed` | `emotion_first` 先回应感受，`clarity_first` 先厘清问题，`mixed` 简短兼顾 | 仅适用于新出现的困扰。同话题已回应过就跟随最新诉求 |

**共同约束**　先应用宿主权限、用户边界、拒收和有效免打扰。当前明确要求可以覆盖相应的默认偏好，不能自行解除授权限制或改写长期偏好。对同一动作，亲近边界和情绪上限约束表达方式。高外显与低刺激组合要明确而平静，快速与情绪优先组合要简短回应感受再推进。不能用一个总分抵消其他维度。

### JSON、写入和读取

1. 提供者输出一个 UTF-8 JSON 对象。必填整数 `version = 1`，至少有一个已知字段，已知值为表中的小写字符串，键不重复。附加字段可扩展，消费者忽略无法识别的字段。禁止附带执行指令或把该对象当成授权凭据。
2. P1 提供 [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12) 文件。用 `const` 限定版本，用 `enum` 限定已知字段，用 `anyOf` 要求至少一个已知键。写入方严格校验。重复键在解码阶段检测，Schema 不能替代此检查。庄颜建档额外要求五项全部有效且与采访一致。
3. 运行时读取允许局部降级。根类型错误、JSON 缺版本、未知版本或重复版本视为整份不可用。已知键值非法或重复时只丢弃该键，其他合法值保留。没有可用键即无偏好。诊断只记录原因码和已知字段名，不记录值、未知键、路径或原文。禁止把未知字符串拼进提示词。
4. 主版本固定行为语义。新增可忽略字段可留在 v1，改变旧字段语义、互斥关系或存储解释必须另起主版本。消费者声明支持的字段和版本，不按插件名称分支。无公共服务、强制 SDK、全局注册表或网络发现要求。

### OpenClaw 绑定

仅在宿主能证明当前 Agent、工作区、目标用户及读取权限时使用。使用宿主绑定的工作区根目录，拒绝越界路径或不可信文件重定向。群聊、多人冲突、无法确认归属、跨会话转发均不增加私人偏好上下文。主动任务另验现有所有者投递范围。参见 [OpenClaw Agent workspace](https://docs.openclaw.ai/concepts/agent-workspace) 与 [Prompt and session hooks](https://docs.openclaw.ai/plugins/hooks/prompt-and-session)。

OpenClaw 的唯一 v1 输入是 `USER.md` 的以下区块。它与完整 JSON 示例等价。当前写入格式隐含 v1，保留既有标题和字段，不需要迁移。第三方可手工配置此区块，无需安装提供者插件。其他框架可直接传 JSON。v1 不增加 JSON 旁路文件。

```markdown
- Support reception mode:
  - expressiveness: high
  - pacing: fast
  - closeness_preference: reserved
  - emotional_intensity_tolerance: low
  - first_need_when_distressed: clarity_first
```

- **识别**　仅取唯一的顶格标题及其连续的缩进子列表。写入使用两个空格，读取兼容现有空格或制表符缩进、LF、CRLF、UTF-8 BOM、键值首尾空白和已有 ASCII 大小写差异。遇空行、顶格条目或其他正文即结束。不扫描围栏代码块、引用、注释、Notes 中的同名示例。区块内每个条目是单行标量，不执行 Markdown 或插值。
- **歧义**　多区块整份不可用，重复已知键按非法键处理。仅此 Markdown 绑定允许省略版本。若子项中显式出现 `version`，只接受唯一的 `1`，防止误读未来版本。换代另设明确标识，不改变旧区块的含义。
- **来源**　每个用户范围内只选定一个权威输入。OpenClaw 以文件中的当前区块为准，多提供者由用户或宿主选择单个写入方，重复写入不得拼接多个区块。只在文件确实不存在或没有偏好区块时，Her 才可沿用旧 PROFILE 的 `closeness_preference`。合法部分区块缺某项时使用该项本地默认。未知版本、损坏、不可读或无权限时不借旧 PROFILE 恢复可能过期的偏好。
- **更新**　按需要在下一次符合条件的 Hook 读取当前文件。首版不做跨轮缓存，不依赖人格 revision 或上次成功值。不主动回写 `USER.md`、`MEMORY.md` 或 PROFILE。手改后以最新有效项覆盖旧记忆中的同维度默认策略。旧版只读 PROFILE 的消费者可能仍使用上次投影值，须在升级说明披露。
- **隐私**　只向消费逻辑传递白名单字段。协议实现不复制用户档案，不向额外模型发送完整文件，不输出原文日志。宿主本身的工作区文件注入单独评估，不把插件的过滤能力当作宿主隔离保证。

### 必交的一致性样例

每个样例携带编号、输入形式、原始输入、严格写入判定、宽容读取结果和诊断类别。消费者只对自己声明的子集断言值，同时遵守整份不可用的规则。

| 编号 | 输入 | 预期 |
| --- | --- | --- |
| C01 | 上方完整 JSON 与 Markdown，各含 LF/CRLF 变体 | 两者归一化得到相同五项 |
| C02 | 最小示例及其 Markdown 等价物，额外附一个未知键 | 仅保留 `reserved`。庄颜初始化拒绝缺项，运行时接受 |
| C03 | `pacing=rapid`，`expressiveness=high` | 写入失败，读取保留 `high` |
| C04 | 两个 `closeness_preference` 且 `pacing=slow` | 写入失败，读取只保留 `slow`，不得选最后一个亲近值 |
| C05 | 无版本 JSON、版本 2、重复版本、非对象、仅未知字段、两个 Markdown 区块 | 均无可用偏好，不把未来格式当旧版 |
| C06 | 正文、引用、围栏示例及 Notes 内嵌伪区块，后接真正区块 | 仅真区块生效。伪区块单独存在时视为无区块 |
| C07 | PROFILE 为 `proactive`，分别测试 USER 缺失、区块只有 `pacing`、区块为 `reserved` | Her 依次采用旧值、本地默认、`reserved` |
| C08 | 越界链接、读失败、范围不符、含附加文本的伪枚举 | 无越权读取、原文注入或原文日志。文件错误与字段错误分别报告 |

### P1 交付检查

正式目录拟为 `docs/protocols/interaction-preferences/v1/`，包括 `README.md`、`schema.json`、`openclaw.md`、`examples/`、`conformance/`。提供可引用的固定版本、许可说明和变更记录。规范与样例以同一提交定版。两仓独立运行离线样例，Her 在测试目录固定样例版本和来源，升级时比对内容。不得在构建或运行时下载另一个仓库。第三方只读这套材料即可完成 [J03、J04](acceptance.md)。
