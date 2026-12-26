# 构建、验证与安装指南（v2.0）

## 环境要求

- **Node.js**：`>=24.0.0`
- **OpenClaw**：`>=2026.12.21`
- **平台**：Windows 原生、Linux、macOS、WSL 均支持（零 POSIX-only 假定，零第三方运行时依赖）

---

## 常用维护命令

```bash
# 1. 类型检查 + 构建 + 全部单元测试（推荐每次提交前执行）
npm run verify

# 2. 真实 OpenClaw >=2026.12.21 隔离集成测试
#    覆盖：npm pack -> openclaw plugins install --accept-capabilities
#         -> after_tool_call_v2 自动演化 -> Gateway WS RPC
#         -> before_tool_call 审批门禁 -> MEMORY/IDENTITY(Avatar) 共存
#         -> Gateway 进程重启持久化
npm run test:integration

# 3. 打包可安装 tarball（产出 persona-skill-2.0.0.tgz）
npm run pack:plugin
```

---

## 安装到本机 OpenClaw

```bash
# 1. 在仓库根目录构建并打包到临时目录（避免污染仓库工作树）
npm run build
npm pack --pack-destination /tmp/persona-pack

# 2. 安装到本机 OpenClaw 并授权声明的能力
openclaw plugins install /tmp/persona-pack/persona-skill-2.0.0.tgz --accept-capabilities --force

# 3. 校验安装与加载状态
openclaw plugins list
```

安装完成后：
- 插件安装目录位于 `~/.openclaw/extensions/persona-plugin`。
- 在 OpenClaw 对话中可直接运行 `/persona status`、`/persona doctor`、`/persona init [--rebuild] [--en]`、`/persona adopt [--dry-run] [--sync]`（别名 `/persona import`）、`/persona export [--sync]`。
- 若本机工作区已有旧版 `1.2.0` `persona/PERSONA_PROFILE.md`，建议先执行 `/persona adopt --dry-run` 预览，再执行 `/persona adopt`（或 `/persona adopt --sync`）无损升级为 v2 受管状态（不触碰 `SOUL.md`、`MEMORY.md`、`USER.md`、`IDENTITY.md`）。

---

## 与 Stella 生态共存说明

- **Her（`stella-timeline-plugin` v3.0+）**：与 `persona-plugin` v2.0 同宿主启用即可。初始化/重建时 `persona-plugin` 发射 `lifecycle_event`（`protocol: "persona_lifecycle_v2"`）触发 Her 写入首条活跃场景；Her 的 `timeline_transition` 工具在确认全部 6 个封闭演化域（`relocation` / `career_change` / `durable_rhythm_change` / `appearance_style_shift` / `living_environment_change` / `durable_habit_change`）后返回 `after_tool_call_v2` 载荷，Zhuang-Yan 自动递增 `revision` 并同步刷新 `persona/PERSONA_PROFILE.md`（仅 `relocation` 定点更新 `IDENTITY.md` 地理字段，绝不触碰 `Avatar:` 与 `MEMORY.md`）。
- **Stella-Selfie（v2.1+）**：初始化/重建返回的 `lifecycle_event` 在 `avatar_missing === true` 时提供 `avatar_prompt_seed` 引导生成初代定妆照；日常运行时可自由写入 `IDENTITY.md` 的 `Avatar:` 与 `AvatarsDir:` 字段，Zhuang-Yan 初始化、重建和搬家演化均保留这些字段，不会覆盖或触发锁死。
- **旧版 workspace skill 目录提示**：若本机 `~/.openclaw/workspace/skills/persona-skill` 仍保留 v1.x 独立拷贝，OpenClaw 可能会提示同名 skill 冲突；确认切换为原生插件后可按需手动备份并移除旧目录。
