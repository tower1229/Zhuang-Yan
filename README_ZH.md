# 庄颜 · OpenClaw 人格访谈

[English](README.md) · [安装、恢复和升级](docs/release-and-install.md) · [文档导航](docs/README.md)

<img src="assets/icon.png" alt="庄颜" width="80" height="80" align="right">

庄颜把一个人的来历、语气、作息和判断方式写进 OpenClaw 的工作区。新开会话后，Agent 可以沿用这个人物。你希望怎样被称呼、什么时候想要建议，则由你在用户资料中单独决定。

## 第一次使用

从已检查的源码构建，使用与插件和宿主均兼容的 Node.js。当前最低 OpenClaw 版本为 `2026.12.21`。

```sh
npm ci --ignore-scripts
npm run pack:plugin
openclaw plugins install ./persona-skill-4.0.5.tgz --accept-capabilities
```

在本人 WebChat 私聊里说“帮我创建一个住在无锡的人格”，也可以用 `/persona init --city CN/Wuxi`。已建档时请明确提出重建，或用 `/persona init --rebuild`。支持中文和英文。

1. 提供自己的 MBTI。选择人物性别、推荐或其他类型、姓名、年龄和五项回应偏好。多项可一次回答。最后可补充本人资料，也可以明确不填。
2. 访谈结束自动生成并展示实际草稿。人物原声按情境单列。可以追问“她不同意我的时候会怎么说”，直接查看原句，不会重写草稿。宿主明确禁止核对草稿展示时保留答案，不发起创作。想修改时直接说，例如“改成园艺师，其他尽量保留”。可随时查看草稿和文件差异，重建期间旧人格继续生效。
3. 看到满意的版本后告诉 Agent“就用这版”。只写入你采纳的版本。`/persona status` 可查同步情况。新开会话后查看效果。

**模型与隐私**　通常一次创作和一次自动审校。每轮创作含修订和补审合计最多四次插件模型请求，可能收费。创作与审校只使用人物材料。主会话及宿主后台模型可能读取访谈记录，另计费用。旧对话、记忆和生活记录仍会影响角色。

**独立使用**　内置 Skill 引导对话。默认支持 `coding` 和 `full`，遵守宿主的显式限制。无需额外工具白名单、逐次批准或其他插件。

## 文件边界

| 目标 | 采纳草稿后 |
| --- | --- |
| `persona/PERSONA_PROFILE.md` | 导出稳定事实，导入时忽略独立和行尾 HTML 注释。上限 1 MiB |
| `SOUL.md` | 整份更新人物自己的来历、声音、判断和边界 |
| `IDENTITY.md` | 更新身份卡的 11 个字段，保留其余原文。头像与参考图由用户设置 |
| `USER.md` | 更新本人选择的字段，按选择追加备注。未填写的项保留原值 |

新流程不读写 `MEMORY.md`。升级前已批准但未完成的旧计划见[恢复指南](docs/release-and-install.md#故障恢复与升级)。日常事件无需改档。Agent 可自行记录已确定的长期变化。迁居时同步身份卡中的地点字段。

## 修改回应方式

在当前 Agent 的 `USER.md` 中编辑对应行。已有列表只改一行，避免重复添加区块。

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

本人私聊确认有效、宿主允许且已完成建档时，启用的逐轮偏好会参考当前文件。你当下的明确要求优先。`proactive` 只描述对话中希望的主动程度，不授权主动联系。[五项偏好的含义和示例](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)。

[恢复中断](docs/release-and-install.md#故障恢复与升级) · [开发与实机验证](docs/release-and-install.md#维护者检查) · [许可证](LICENSE)
