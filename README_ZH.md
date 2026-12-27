# 庄颜 · 给 OpenClaw 的人格访谈

[English](README.md) · [文档导航](docs/README.md) · [安装与恢复](docs/release-and-install.md) · [第三方接入](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)

<img src="assets/icon.png" alt="庄颜" width="80" height="80" align="right">

庄颜通过一次访谈，和你一起确定一个人物的经历、个性和日常习惯。用最多两道可跳过的选择题确认，**希望对方怎样回应你**。人物可以很健谈，也可以在你需要安静时停下来听。

## 第一次使用

原生插件 `persona-plugin` 支持 OpenClaw `>=2026.12.21`。使用 `2026.12.21` 时，Node.js 须满足 `>=24.16.0 <25 || >=26.1.0`。在可信源码根目录构建，安装前检查插件申请的能力。

```sh
npm ci
npm run pack:plugin
openclaw plugins install ./persona-skill-2.0.0.tgz --accept-capabilities
openclaw plugins list
```

使用 `coding` 等受限工具配置时，在目标 Agent 的 `tools.alsoAllow` 里追加 `persona_lifecycle_status`、`persona_lifecycle_doctor`、`persona_interview_advance`、`persona_commit_initialization` 和 `persona_rebuild_managed_profile`。保留现有限制。使用支持插件审批的 OpenClaw 控制台，重启网关后开始。确认预览只授权起草，写入仍需宿主审批。

1. 在本人私聊发送 `/persona init` 或“初始化人格”。留在同一会话完成访谈。普通对话不会启动采访。
2. 先核对覆盖范围。已有目标文件时将进入重建。请备份手工内容，确认后再继续。
3. 从菜单选择 MBTI，接受推荐或手选搭档，选择性别、名字和年龄。相处题可全部跳过，预览确认后再写入。缺少称呼、时区或代词无需填空。
4. 预检通过后，在 OpenClaw 中确认写入。用 `/persona status` 查看进度，`/persona doctor` 检查同步结果。

**受管人格完成初始化后，偏好自动用于本人私聊。** 已有受管档案和有效区块也可直接使用，无需重填问卷、绑定设备或另授最终模型请求权限。单独安装 `clawhub install persona-skill` 只提供文件起草指导。两种方式的区别见[安装指南](docs/release-and-install.md)。

## 想改变回应方式

如果你说“有点低落，还没想好怎么说”，你可能更希望听到“慢慢来，想说的时候我在”。在当前 Agent 的 `USER.md` 找到下面的列表，把亲近偏好改为 `reserved`。**已有列表只改对应的一行**，不要再追加一份。

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

下一次符合条件的私聊会读取新值。其他四项控制关心的表达方式、对话节奏、情绪上限，以及遇到新困扰时先回应感受还是先理清事实。[查看五项选择和完整示例](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)。

明确的当轮要求优先。比如你说“别安慰我，直接分析”，本轮就应直接分析。改动不会重写 `MEMORY.md` 或递增人格版本。要停用这项功能，可单独关闭 [`enableInteractionPreferences`](docs/release-and-install.md#逐轮接收偏好)。

## 哪些文件会变化

| 文件 | 记录什么 | 初始化或重建 |
| --- | --- | --- |
| `persona/PERSONA_PROFILE.md` | 可供其他工具读取的稳定人物事实 | 整份写入 |
| `SOUL.md` | 人物的声音、来历、判断和边界 | 整份写入 |
| `MEMORY.md` | 关系状态、有效和应避免的互动方式 | 整份写入 |
| `USER.md` | 称呼、用户资料和实际选择的接收偏好 | 整份写入 |
| `IDENTITY.md` | 姓名、城市等身份信息 | 仅更新受管字段，保留头像和其他外部行 |

主头像由用户通过已有的 Stella-Selfie 流程设置。庄颜不检查头像，也不发起图片生成。日常演化只更新受管档案及其导出文件，迁居时另更新身份卡的地理字段。

初始化、重建、接管旧档案和迁居都核对[离线城市表](assets/cities.md)。例如 `/persona init --city CN/成都`。遇到重名请补充地区，例如 `US/NE/Hastings`。名录没有覆盖所有真实城市，无法确认时先核实拼写或地区。导出档案中的城市 ID 可供 Her 和 Stella-Selfie 本地复核。

## 与 Her 一起使用

庄颜可以独立工作。安装 [Her](https://github.com/tower1229/Her) 后，普通对话中庄颜提供互动指引，Her 提供时间线事实。新建或重建成功时，Her 可据此写入首个场景。长期搬家、换工作等变化则通过单独的[演化接口](docs/persona-skill-design.md#长期变化如何生效)处理。

Her 的主动问候默认关闭。启用并通过接收者、同意和时间检查后，Her 只读取外显、亲近和情绪上限。偏好不会授权联系。第三方应用也可以只实现自己需要的字段，参见 [Interaction Preferences v1](docs/protocols/interaction-preferences/v1/README.md)。

## 继续阅读

- [指定城市、接管旧档案、恢复中断的写入](docs/release-and-install.md)
- [问卷如何变成行为，哪些私聊会生效](docs/persona-skill-design.md)
- [用同一个情境比较不同答案](docs/persona-initialization-evaluation.md#37-接收偏好-ab-差异)
- [维护和测试](docs/README.md#维护与验收) · [项目仓库](https://github.com/tower1229/Zhuang-Yan) · [反馈](https://github.com/tower1229/Zhuang-Yan/issues) · [MIT-0](LICENSE)

> 名字取自《三体》中的庄颜。我们想保留的是那份默契。在漫长而琐碎的日常里，有人懂得你的沉默，也珍惜你的认真。
