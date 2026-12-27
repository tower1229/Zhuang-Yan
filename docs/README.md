# 庄颜文档

[中文首页](../README_ZH.md) · [English](../README.md) · [公开协议](protocols/interaction-preferences/v1/README.md)

## 先选要办的事

| 我想…… | 去哪里 | 读完可以做什么 |
| --- | --- | --- |
| 第一次初始化 | [安装与访谈](release-and-install.md) | 选择原生插件或独立 Skill，核对覆盖范围 |
| 调整几句回复的风格 | [改一个选项](protocols/interaction-preferences/v1/guide.zh-CN.md#改一个选项) | 编辑当前工作区的 `USER.md`，在本人私聊验证 |
| 排查没生效或写入中断 | [逐轮偏好](release-and-install.md#逐轮接收偏好) · [故障恢复](release-and-install.md#故障恢复与升级) | 区分未建档、身份不明、选项无效和投影未完成 |
| 理解人物和偏好的关系 | [架构设计](persona-skill-design.md) · [行为对照](persona-initialization-evaluation.md#37-接收偏好-ab-差异) | 追踪问卷、记忆起草与本轮行为 |
| 接入问卷、其他 Agent 或提醒服务 | [中文接入指南](protocols/interaction-preferences/v1/guide.zh-CN.md) · [规范与示例](protocols/interaction-preferences/v1/README.md) | 从一个字段开始，离线验证输入与输出 |

## 三种数据分别由谁维护

| 数据 | 写入方 | 读取方式 |
| --- | --- | --- |
| 用户接收偏好 | 用户或选定的提供方，例如庄颜 | [一个公开列表](protocols/interaction-preferences/v1/openclaw.md)。聊天用五项，Her 问候用三项 |
| 人物的稳定事实 | 受管模式由庄颜维护 | [PROFILE 导出](../references/runtime-context/persona-profile-consumption-guide.md)。变更经[六个演化域](persona-skill-design.md#长期变化如何生效)校验 |
| 当前活动和过往场景 | 可选的 Her 插件 | 由时间线提供。问候的授权、暂停和回执也由 Her 独立处理 |

只改用户的互动偏好，通常更新第一行所指的列表就够了。只有需要重新塑造人物时才考虑重建。

## 维护与验收

- **检查访谈**　[Skill 执行说明](../SKILL.md) → [采访顺序](../references/protocols/initialization-flow.md) → [起草规范](../references/protocols/drafting-spec.md) → [结构模板](../references/runtime-context/template-pack.md)。另见 [SOUL 骨架](../references/runtime-context/SOUL.template.md) 和[城市来源](../assets/cities.md)。
- **更新已有事实**　先查[增量更新规范](../references/protocols/persona-update.md)。受管模式不直接编辑 PROFILE。
- **测试与打包**　[构建和单仓测试](release-and-install.md#维护者检查) · [初始化测评表](persona-initialization-evaluation.md) · [协议用例](protocols/interaction-preferences/v1/conformance/cases.json)。
- **查看验收证据**　源码仓库的 `reports/interaction-preferences-v1/README.md` 索引实装复验与历史轮次。计划在 `plans/interaction-preferences-v1/`。这些记录仅保存在源码仓库，插件安装包不附带用户档案或对话回执。
