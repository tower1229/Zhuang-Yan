# 分发与验证

先看仓库脚本如何选择发布目录，再核对[发布说明](https://docs.openclaw.ai/clawhub/publishing)和 [ClawHub CLI](https://docs.openclaw.ai/clawhub/cli)。

- Skill 使用 `clawhub skill publish <skill-dir>`。`openclaw skills` 管理目标 Agent 的技能。不要把批量 `clawhub sync` 当作本地验包。
- 外部原生插件需先核对[插件入口与清单](skills-and-plugins.md)。在 `package.json` 显式声明 `openclaw.compat.pluginApi` 和 `openclaw.build.openclawVersion`，分别依据支持范围和实际构建版本填写。用 `clawhub package publish <source> --family code-plugin --dry-run` 预览解析结果。预览不上传，但可能运行打包步骤，先检查来源与脚本。

## 庄颜发布检查

- 核对 `CONTRIBUTING.md`、`docs/release-and-install.md` 和 `tests/package-contract.test.mjs`。区分现有的 `persona-skill` 独立技能条目和 `persona-plugin` 原生插件身份。计划发布插件时单独确认包名、发布者权限与包类型。
- 已完成构建后，用 `npm pack --offline --ignore-scripts` 在可写的隔离目录生成并检查归档。对照 `package.json` 的 `files`，确认 `dist/index.js`、`openclaw.plugin.json`、根 `SKILL.md`、引用文档和所需资源齐全，排除 `.codex`、真实档案和本机配置。
- 记录版本、提交和归档 SHA-256。需要 ClawHub 校验时按贡献指南将 `clawhub package validate` 报告写到包外。预览要使用审定的归档，无法据此确认注册表所有权。
