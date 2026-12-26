# 构建、验证与安装指南（v2.0）

## 环境要求

- 插件要求 Node.js `>=24.0.0`。使用 OpenClaw `2026.12.21` 时，按宿主要求使用 `>=24.16.0 <25 || >=26.1.0`。
- **OpenClaw**：`>=2026.12.21`
- **平台**：Windows 原生、Linux、macOS、WSL 均支持（零 POSIX-only 假定，零第三方运行时依赖）

---

## 常用维护命令

```bash
# 在新检出的仓库根目录安装锁定的依赖
npm ci

# 1. 类型检查 + 构建 + 全部单元测试（推荐每次提交前执行）
npm run verify

# 2. 真实 OpenClaw >=2026.12.21 隔离集成测试
#    覆盖：npm pack -> openclaw plugins install --accept-capabilities
#         -> after_tool_call_v2 自动演化 -> Gateway WS RPC
#         -> before_tool_call 审批门禁 -> MEMORY/IDENTITY(Avatar) 共存
#         -> 拒绝清空必填列表、核对重放事件与当前档案的版本
#         -> 双 Agent 隔离、201 次演化归档、Gateway 重启后补写
npm run test:integration

# 3. 打包可安装 tarball（产出 persona-skill-2.0.0.tgz）
npm run pack:plugin
```

---

测试入口 `scripts/run-openclaw-integration.mjs` 负责打包和隔离安装。`scripts/integration/` 分别管理宿主加载、Gateway 进程、RPC 通信和验收场景。RPC 子进程退出、管道断开或请求超时都会结束对应等待。测试关闭 Gateway 与客户端后清理临时目录。

## 安装到本机 OpenClaw

```bash
# 1. 在已安装依赖的仓库根目录打包
npm run pack:plugin

# 2. 安装到本机 OpenClaw 并授权声明的能力
openclaw plugins install ./persona-skill-2.0.0.tgz --accept-capabilities

# 3. 校验安装与加载状态
openclaw plugins list
```

安装完成后：
- 插件安装目录位于 `~/.openclaw/extensions/persona-plugin`。
- 在 OpenClaw 对话中可直接运行 `/persona status`、`/persona doctor`、`/persona recover`、`/persona init [--rebuild] [--en]`、`/persona adopt [--dry-run] [--sync]`（别名 `/persona import`）、`/persona export [--sync]`。
- 若本机工作区已有旧版 `1.2.0` `persona/PERSONA_PROFILE.md`，建议先执行 `/persona adopt --dry-run` 预览，再执行 `/persona adopt`（或 `/persona adopt --sync`）无损升级为 v2 受管状态（不触碰 `SOUL.md`、`MEMORY.md`、`USER.md`、`IDENTITY.md`）。

---

## 故障恢复与升级

1. 先运行 `/persona doctor`。若提示 `persona_storage_unavailable`，先恢复宿主持久化存储，禁止使用独立 Skill 绕过托管直接写文件。多 Agent 下请确认当前 Agent 和宿主解析的工作区。RPC 传入的路径必须与其一致。
2. 收到 `projection_pending` 或 `projection_warning` 时，权威记录可能已经提交。解除文件占用或权限错误。如果提示临时文件未能清理，按提示核对同目录下的文件名和内容。该文件可能含有草稿，确认无人使用后再处理。若迁居时缺失 `IDENTITY.md`，先恢复原文件。初始化或重建期间，若尚未同步的文件在审批后被修改，先备份更改并恢复到审批时的内容或缺失状态。IDENTITY 只检查受管字段，头像等外部行可正常修改。
3. 在原工作区运行 `/persona recover`，或重试同一批准稿或同一演化事件。已完成的文件不会被重新初始化，revision 不变。如需由 Her 的工具钩子接收冷启动事件，应在原会话重试同一批准稿。命令恢复不会重新触发工具钩子。运行 `/persona doctor` 再次确认。单独重新导出受管 PROFILE 可用 `/persona export --sync`，它也会重试尚未同步的迁居字段。初始化未完成时必须先恢复。
4. 从旧版升级时，未绑定工作区的采访需要重新开始。旧快照仍可读取。事件归档从升级后开始，旧版本已裁掉的 ID 无法找回。主记录保留最近 200 项，历史归档占用宿主存储配额。空间不足时停止新提交，先检查宿主配额和日志，避免直接清空事件或状态库。

## 与 Stella 生态共存说明

- **Her（`stella-timeline-plugin` v3.0+）**：与 `persona-plugin` v2.0 同宿主启用即可。初始化/重建时 `persona-plugin` 发射 `lifecycle_event`（`protocol: "persona_lifecycle_v2"`）触发 Her 写入首条活跃场景；Her 的 `timeline_transition` 工具在确认全部 6 个封闭演化域（`relocation` / `career_change` / `durable_rhythm_change` / `appearance_style_shift` / `living_environment_change` / `durable_habit_change`）后返回 `after_tool_call_v2` 载荷，Zhuang-Yan 自动递增 `revision` 并同步刷新 `persona/PERSONA_PROFILE.md`（仅 `relocation` 定点更新 `IDENTITY.md` 地理字段，绝不触碰 `Avatar:` 与 `MEMORY.md`）。
- 主头像由用户按 Stella-Selfie 现有流程设置。庄颜不处理头像字段，生命周期事件不含头像缺失标记或图片提示词。
- **旧版 workspace skill 目录提示**：若本机 `~/.openclaw/workspace/skills/persona-skill` 仍保留 v1.x 独立拷贝，OpenClaw 可能会提示同名 skill 冲突；确认切换为原生插件后可按需手动备份并移除旧目录。
