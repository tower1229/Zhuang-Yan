# 安装、访谈与恢复

[文档首页](README.md) · [访谈](../references/protocols/initialization-flow.md) · [查看与维护](#命令速查) · [排障](#故障恢复与升级)

## 安装原生插件

从已审查的源码构建。`persona-skill` 是 npm 包名，`persona-plugin` 是插件 ID。v4 自带访谈 Skill。原有独立 Skill 无法提供受管存储、私聊确认和恢复，升级时检查是否存在同名副本。插件使用宿主已配置的模型，不需要另配长期密钥。

支持 OpenClaw `>=2026.12.21`，Node.js `>=24.22.1 <25 || >=26.12.1`，还应符合宿主版本要求。先备份目标工作区、OpenClaw 配置、状态目录和现有插件包。以下命令安装本地归档。

```sh
npm ci --ignore-scripts
npm run pack:plugin
openclaw plugins install ./persona-skill-4.0.5.tgz --accept-capabilities
openclaw config validate
openclaw plugins inspect persona-plugin --runtime
```

核实插件来源和能力后再安装。更新已安装的本地包时，先停止旧写者并等待在途调用结束。在上述安装命令加 `--force --no-enable` 保留原有启用选择，检查配置后按需重启网关，核对启用状态。不要在同一工作区同时运行两个 Gateway 写者。重启后在本人 WebChat 私聊查看 `/persona status`。

### 保留现有人格升级

保留原 Agent、工作区和 retained 状态。可读取 v2 和 v3 的受管记录、快照和历史变更。旧版生成许可、待批准命令和回执不能写入。旧访谈先检查当前步骤，恢复后须在本版展示草稿。`receiptTtlMs` 仅兼容读取，现已忽略。升级前已提交但未同步的操作见[恢复说明](#故障恢复与升级)。

日常长期变化改用[直接变更工具](../references/protocols/persona-update.md)。需要回退时停止新版写入，保留升级后的记录、待同步计划与用户文件。用副本验证旧版读兼容性再切换。记录不兼容时使用可读它的版本恢复，切勿直接覆盖新成果或重放付费操作。

### 手写档案与大小限制

`persona/PERSONA_PROFILE.md` 与 `IDENTITY.md` 各自的 UTF-8 文件上限为 1 MiB，`USER.md` 仍为 256 KiB。待确认草稿及备份另有存储上限。处理较大的旧文件时，先查看预览和空间检查结果。

导入档案时，HTML 注释可以独占一行、跨行或跟在完整字段值后。`- occupation_style: 茶师 <!-- 旧备注 -->` 只导入“茶师”。嵌套、未闭合、多余的结束标记和在同一行把字段拆成几段的注释会使导入失败。正文和兼容 YAML 块中的同名字段也会被拒绝。注释不属于导出的稳定事实，重新生成标准档案时不会保留，请自行留存原文。

## 完成一次访谈

在本人 WebChat 主会话或私有 Dashboard 会话表明建档意图。也可发送下列可选命令。指令参数采用空格分隔。对话中的例句、否定句和转述不触发初始化。

| 目标 | 开始命令 |
| --- | --- |
| 指定含空格的城市 | `/persona init --city US/New York` |
| 只指定地区并用英文访谈 | `/persona init --region CN --en` |
| 从全球目录抽取 | `/persona init --global` |
| 重新创建受管人格 | `/persona init --rebuild --city CN/Wuxi` |

默认简体中文，可选英文。`--city`、`--region`、`--global` 三选一，也可以都不填。歧义名称使用 `CC/Area/City`。自动选址参考用户时区、宿主时区、地区和全球目录。自动抽到的地点和用户时区都不加入创作请求。

按[访谈](../references/protocols/initialization-flow.md)回答自己的 MBTI、角色选择、五项偏好，最后决定是否补充资料。可一次多答。最后一题结束自动创作、审校并展示草稿。新建和重建都等待本人在之后的回合选定展示稿。修改后重新展示，未采纳前不发布。访谈保留一小时。用 `status` 核对受管版本和待同步项。`host_loaded=unknown` 表示还未核实宿主是否重新加载。

## 命令速查

一般可直接说出需求。下表列出可选的 `/persona` 子命令。维护命令直接执行，涉及旧文件时请先核实目标。

| 目的 | 子命令 |
| --- | --- |
| 访谈 | `init`、`resume`、`back 1` 至 `back 7`、`cancel` |
| 调整 | `occupation TEXT` 指定职业，`redraw` 重新取样，`regenerate` 保持选型重新创作 |
| 用户资料 | `preferences`、`reuse FIELD`、`clear FIELD`、`keep-remaining`、`repeat-note` |
| 只读 | `candidate [PAGE]`、`diff [PAGE]`、`status`、`doctor`、`export [PAGE]` |
| 文件维护 | `adopt [--sync]` 接管旧档案，`export --sync` 同步受管档案，`recover` 恢复已提交操作 |
| 纠正受管事实 | `correct JSON` 接收一项[增量](../references/protocols/persona-update.md)，`clear-legacy-closeness` 移除旧档案的亲近偏好 |

自然对话使用 `coding` 或 `full` 无需单独补充工具。已有宿主限制继续生效。发现目标不可写、原文件有手写内容或写工具不可用时，先说明具体原因。身份行的尾注可移到独立行。可指定保留现有 SOUL，或就特定文件作出替换选择。只看已有稿件无需付费。

### 模型与费用

插件通常请求一次创作和一次独立审校。每轮创作含修订与补审共至多四次。`llmSynthesisTimeoutMs` 默认 120 秒，可设 5–180 秒。`llmReviewTimeoutMs` 默认 15 秒，可设 1–60 秒。两项配置以毫秒填写。主会话、宿主重试和其他工具另计。取消不能撤回已发送的请求。

`enableLlmQualityReview` 默认开启。首次审校暂不可用会保留候选，单独要求补审不会写入。已经看到该稿并选定它时，可在补审通过且内容未变后直接提交。主动关闭可选的自动审校仍须本人审阅。明确拒稿需改稿复审，不能降级放行。

## 逐轮接收偏好

`plugins.entries.persona-plugin.config.enablePromptInjection` 和 `enableInteractionPreferences` 默认开启。可单独关闭接收偏好，或用总开关关闭全部附加上下文。标准工作区的加载仍由宿主决定。`ownerDeviceId` 缺省为空，只有确知专用设备时才考虑设置，不能用共享设备代替本人。

已建档且本人私聊与宿主权限均能核实时，插件才会读取当下的 `USER.md` 来构建偏好。已有 `hooks.allowModelRequest` 的环境沿用最终请求路径，其他环境使用受限的逐轮提示。群聊、后台任务、权限不明时不添加。既有历史消息和宿主启动文件仍可能影响结果。整个 USER 文件最大为 256 KiB。

长期变化提示只取当前档案的有效字段，最多 4096 个序列化 JSON 单元。档案不可用或仍在同步时暂不注入其中事实。档案被编辑时省略相冲突的字段。独立的 USER 偏好继续生效。住所只在归属城市与现居地匹配时进入提示。v1 无法证明各个常去地点在迁居后的归属，因此迁居后不将这类列表作为当前地点发送。

## 故障恢复与升级

| 现象 | 安全操作 |
| --- | --- |
| 尚未建档，已有旧 PROFILE | `/persona adopt` 接管现有档案。普通采纳只建立受管记录，明确 `--sync` 才规范化文件 |
| `pending=true`，文件被占用 | 解除占用后用 `/persona recover`。能确认已写入的目标只补进度，费用与版本不重复 |
| 当前 SOUL 要保留 | `/persona keep SOUL.md`。旧声音可能继续生效。恢复获批正文则用 `/persona restore SOUL.md` |
| 用户删掉新增备注，或替换结果不明 | `/persona keep USER.md notes` 保留现状，或 `/persona restore USER.md notes` 按原计划补记。其他具体字段用 `keep USER.md name` 等 |
| 身份卡有手改 | `keep IDENTITY.md vibe` 等可保留非锁定卡片项。锁定事实需检查 `restore IDENTITY.md` 或按支持范围改正 |
| PROFILE 被手改 | `restore PROFILE` 按受管记录恢复。需要保全时先在 `persona/` 保存并核验原件，包含外部内容。保全失败或文件再变时不会覆盖 |
| 旧版待恢复的 USER 无法核实 Notes | `retain-old-user` 明确保留现有 USER 并放弃这一份遗留写入。不会追加已删备注 |
| 旧版整稿依据不完整或字段顺序使原摘要无法复核 | `review-legacy` 用原版本重新核对并执行未完成写入。保留旧 MEMORY、USER。PROFILE 和受管身份只取已提交档案，旧 SOUL 可能无法核验，可改用 `review-legacy --keep-soul` 保留现有文件 |
| 旧版最后一步已清除 USER 依据 | `review-legacy` 依据已提交合同恢复受管身份，未核实的卡片描述保留现状 |
| 旧版普通同步缺少逐文件证据 | `review-legacy` 核对目标并沿用原版本同步 |
| 升级前已批准的五文件建档 | `recover` 只按原证据续做。旧 MEMORY 不可核实时可用 `retain-old-memory` 保留原件。证据不足的其他冲突需要核对原备份 |
| 宿主禁止读取会话，或缺少草稿展示核验接口 | 访谈答案保留，停止创作和采纳。已有草稿仍可查看，其他能力按各自宿主限制运行。恢复后可从原私聊继续 |
| 未看到草稿或会话中断 | 核对 `status`。请在原私聊重看当前稿，不重复创作 |

## 维护者检查

先安装锁文件依赖。在本仓运行以下命令，集成测试在新目录安装实际 tarball，用本地合成模型检查真实私聊展示、采纳、持久化与重启。

```sh
node docs/protocols/interaction-preferences/v1/examples/verify.mjs
npm run verify
npm run test:integration
```

`OPENCLAW_PACKAGE_ROOT` 可指向已核验的兼容宿主。独立测试无须伙伴包。可选联调在 Her 仓库调用其 `scripts/interaction/run.mjs`，显式传入已构建的插件目录。使用 `node scripts/integration/export_interaction_fixture.mjs <新文件>` 导出旧版五文件样本。加 `--v3` 通过本仓构建后的合成访谈生成四文件样本，无需网络或真实工作区。
