# 安装、访谈与恢复

[文档首页](README.md) · [命令速查](#命令速查) · [偏好排障](#逐轮接收偏好) · [升级与恢复](#故障恢复与升级) · [维护者检查](#维护者检查)

## 选一种使用方式

| 需求 | 方式 | 能力 |
| --- | --- | --- |
| 维护长期人格，在本人私聊使用问卷偏好 | 原生插件 `persona-plugin` | 受管状态、采访、预检、写入审批、恢复和逐轮偏好。内含 Skill |
| 只在未受管工作区按指引起草文件 | 独立 Skill | `clawhub install persona-skill`。没有插件的存储、命令和逐轮钩子 |

以下步骤适用于原生插件。无需单独安装 Her 或配置额外的模型密钥。宿主仍需可用的对话模型。独立 Skill 与插件自带的同名 Skill 可能冲突，升级前先确认加载来源，备份旧工作区副本。

## 安装原生插件

插件要求 Node.js `>=24.0.0` 和 OpenClaw `>=2026.12.21`，实际 Node.js 版本还须满足宿主要求。以 OpenClaw `2026.12.21` 为例，可使用 `>=24.16.0 <25 || >=26.1.0`。以下命令适用于 Windows、macOS 和 Linux。

先备份现有工作区、配置及宿主状态。从经过检查的源码根目录构建。如已有可信安装包，可直接从安装命令开始。安装前核对来源和申请的宿主能力。

```sh
npm ci --ignore-scripts
npm run pack:plugin
openclaw plugins install ./persona-skill-2.0.0.tgz --accept-capabilities
openclaw plugins list
```

确认列表中 `persona-plugin` 已加载，再在私聊中发送 `/persona status`。宿主提示需要重启时，先完成重启。直接解压文件可能缺少安装时登记的能力。安装选项见 [OpenClaw 插件命令](https://docs.openclaw.ai/cli/plugins)。

### 保留现有人格升级

已安装原生插件时，先记下 `/persona status` 的受管状态和版本。备份配置、状态库和工作区五份文件，保留原安装包。开发包可能共用版本号，请以来源提交和 SHA-256 区分。

确认当前安装来自本地归档、目标 Agent 和工作区不变，核对能力清单后执行以下命令。两款插件一起升级时，可在安装完两个包后重启一次。

```sh
openclaw plugins install ./persona-skill-2.0.0.tgz --force --no-enable --accept-capabilities
openclaw config validate
openclaw gateway restart
openclaw plugins inspect persona-plugin --runtime
```

从本地源码仓库直接同步升级时，也可使用一键脚本（自动构建、在临时目录打包、带 `--force --no-enable --accept-capabilities` 覆盖安装并校验已安装产物的 SHA-256，可选加 `-- --restart` 重启 Gateway）：

```sh
npm run sync:local-openclaw
# 或同步后自动重启 Gateway：
npm run sync:local-openclaw -- --restart
```

用 `/persona status` 和 `/persona doctor` 复查。升级本身不应生成新版本或覆盖任何回答。如受管状态改变，先核实 Agent、工作区和存储位置，保留现场。不要运行 `/persona init` 试图找回原人格。

## 完成一次访谈

1. **选择起点。** 新建使用 `/persona init`。如果想保留旧版人物，先看[接管步骤](#故障恢复与升级)。已受管且只想改接收偏好时，直接编辑 [USER 区块](protocols/interaction-preferences/v1/guide.zh-CN.md#改一个选项)。
2. **核对覆盖范围。** 发现已有目标会进入重建。SOUL 和 persona/PERSONA_PROFILE.md 整份重写，IDENTITY（保留 Avatar/Appearance）、USER（保留已有 Notes）与 MEMORY（仅更新 BEGIN/END 受管块，保留标记外长期记忆）仅定点更新受管区域。确认前备份手工内容。采访过程中出现新的目标文件也要重新确认。
3. **在同一会话逐题回答。** 确定人物后，依次回答五项接收偏好，再补充称呼、代词和需要记住的边界。进入起草阶段时锁定素材，改稿和审批重试沿用同一份抽样。
4. **审阅并批准。** 本地预检通过后才会申请本次写入。用 `/persona status` 查看 `active_interview.approval`。等待中的请求不要重复提交。`cancelled`、`timeout` 或 `deny` 表示请求已结束，可明确要求用本轮答案重新申请。可选模型审校在批准后执行。
5. **确认结果。** 只有工具明确返回成功、给出新版本并完成文件同步，才算本次建档完成。用 `/persona doctor` 复查。如果文件尚未写完，先恢复。

### 选择人物所在城市

默认按已确认的用户时区、宿主时区、宿主地区、全球寻找候选。可单选 `--city`、`--region` 或 `--global`。例如 `/persona init --city CN/成都`、`/persona init --region CN` 或 `/persona init --global`。重名时可用 `--city US/NE/Hastings`。无效或冲突的选项不会重启原采访。`last_draw` 显示最近一次提交的来源。详见[离线城市库](../assets/cities.md)。

### 校验、迁居与旧档

抽样范围是随包提供的有限城市表。它覆盖大陆 694 座城市，海外采用城市统计或当地建制口径。旧版本包含的部分居民点不再参与抽样。指定城市须在表内唯一匹配，单独的时区不能区分同名城市。用户时区只影响抽样池，不证明用户住在某座城市。

预检、提交、旧档接管和迁居都会检查地名及其国家、地区和时区。旧采访的锁定结果失效时，重新用 `/persona init` 开始。旧档接管失败时先核对原档案，必要时补 `home_area` 或在 `home_city` 使用 `CC/area/city`。不会自动迁移旧档，也不会就近改成另一座城市。

导出时在 Meta 写入 `home_city_id` 和 `home_area`，建档事件可携带同名字段。迁居补丁仍按旧格式计算摘要。省略国家和时区时取新城市的国家代码和时区。原来的 `base_environment` 保留，Identity 的 `base_environment_city_id` 标记所属城市。新城市没有对应描写时，Her 与自拍会跳过旧背景。确认新环境后再用 `living_environment_change` 更新。

## 命令速查

在 OpenClaw 对话里发送这些命令。命令自身由宿主处理，后续对话和可选审校仍可能调用模型。

| 命令 | 用途 |
| --- | --- |
| `/persona status` | 当前版本、人物、最近抽样、演化与同一工作区的采访状态 |
| `/persona doctor` | 检查受管状态、文件与待同步项 |
| `/persona init [--rebuild] [--en] [--city CC/City \| --region CC \| --global]` | 开始新访谈，`--en` 使用英文 |
| `/persona resume [--confirm-overwrite]` | 恢复符合条件的旧版未绑定采访 |
| `/persona adopt [--dry-run] [--sync]` | 接管旧 PROFILE，别名 `/persona import` |
| `/persona export [--sync]` | 查看合同，加 `--sync` 时同步导出 |
| `/persona recover` | 重试未完成的文件同步，不重复提交版本 |

## 逐轮接收偏好

受管人格完成新建、重建、接管或恢复后，已有的有效选项自动用于[本人私聊](persona-skill-design.md#私聊范围与验收证据)。升级后同样适用。缺哪一项就跳过哪一项。无须另批每轮偏好、填写设备 ID 或授予读取最终模型请求的权限。文件覆盖、主动联系及其他操作保留各自的权限要求。

**验证一次修改。** 把已有 `closeness_preference` 从 `proactive` 改为 `reserved`，在本人私聊说“有点低落，没想好怎么说”。下一次合格对话应留出空间，避免追问。无需重启。对比时只换一个选项，详见[测试方法](persona-initialization-evaluation.md#37-接收偏好-ab-差异)。

| 遇到的情况 | 依次检查 |
| --- | --- |
| 看不出变化 | `status` 中 `managed` 是否为真，`doctor` 是否有待同步项。再检查当前工作区的 [USER 格式](protocols/interaction-preferences/v1/openclaw.md)。诊断健康并不保证每一项偏好都有效 |
| 只有部分会话有效 | 本人私聊才适用。群聊、转发、身份不明、采访和定时任务不追加。检查宿主是否禁止 `allowConversationAccess` 或 `allowPromptModification`，以及是否保留旧的 `ownerDeviceId` 限制 |
| 想只关闭偏好 | 将 `plugins.entries.persona-plugin.config.enableInteractionPreferences` 设为 `false` 并重启 Gateway。采访、授权提醒和演化仍可用。恢复 `true` 可重新启用 |
| 想关闭全部提示 | 总开关为 `plugins.entries.persona-plugin.config.enablePromptInjection`。两个开关默认都开启 |
| 旧偏好似乎还在 | 默认路径只限定当前消息。历史消息、工作区启动文件和原 MEMORY 仍可能影响模型。可另开会话复查 |

已允许 `hooks.allowModelRequest` 的环境沿用 `before_model_request`。取消该权限并重新加载后使用普通提示路径。两条路径互斥。插件不会替用户修改宿主授权。

## 故障恢复与升级

| 当前状态 | 下一步 |
| --- | --- |
| 已有旧版 `1.2.0` PROFILE，尚未受管 | 先 `/persona adopt --dry-run`，确认后 `/persona adopt`。需要同步导出 PROFILE 时使用 `/persona adopt --sync`。接管不会重写另外四份文件，也不会自动补出缺失的问卷答案 |
| 旧采访仍活跃，同时缺工作区绑定和采访 ID | 本人在原会话发送 `/persona resume` 保留回答。若已有目标文件，核对清单后发送 `/persona resume --confirm-overwrite`。旧审批失效。已绑定到其他工作区的采访不能迁移 |
| `persona_storage_unavailable` | 恢复宿主的持久化存储并确认 Agent 与工作区。不要用独立 Skill 绕过受管写入 |
| `projection_pending` 或 `projection_warning` | 权威记录可能已提交。先备份手改内容，排除文件占用和权限问题。若待写文件已变化，核对并恢复到审批时的内容或缺失状态，再执行 `/persona recover` |
| 只有 PROFILE 缺失或落后 | 先恢复未完成的初始化，再执行 `/persona export --sync`。发现迁居字段待补写且 IDENTITY 已丢失时，先找回原文件 |

恢复后再次执行 `/persona doctor`。需要 Her 收到首个场景事件时，在原会话按工具指引重试同一批准稿。命令恢复不会重放工具钩子。若提示遗留临时稿，核实内容和使用情况后再处理。

旧快照仍可读。主记录保留最近 200 个事件，升级后的更早事件另行归档。旧版本已经删除的 ID 无法找回。存储空间不足时先核对配额和日志，不清空状态库。

**回退版本前**，先停用旧版无法识别暂停的问候。保留受管记录、原始文件、审批、拒收和暂停状态。清除目标版本不识别的 `enableInteractionPreferences` 或 `ownerDeviceId` 配置，核对旧版可能仍使用 PROFILE 中的亲近值。

## 维护者检查

在已安装依赖的源码根目录运行。单仓作业无需 Her。

```sh
node docs/protocols/interaction-preferences/v1/examples/verify.mjs
npm run verify
npm run test:integration
```

`verify` 检查类型、构建和单测。集成测试在临时目录打包并安装，验证宿主权限、审批、演化、跨 Agent 隔离和重启恢复。网关与客户端退出后清理临时目录。

联调时运行 `node scripts/integration/export_interaction_fixture.mjs fixture.json`，输出文件名必须尚不存在。将合成问卷、草稿模板、第三方区块和新包交给 Her 的 `scripts/interaction/run.mjs`。回退验证还需改造前的两个可信安装包。测试工具只随源码提供。第三方接入只需[公开规范与样例](protocols/interaction-preferences/v1/README.md)。
