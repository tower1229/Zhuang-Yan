# 庄颜插件运行时

`package.json` 的包名为 `persona-skill`，插件 ID 为 `persona-plugin`。清单 `skills: ["."]` 加载根 `SKILL.md`。从 `index.ts` 跟到 `src/runtime/register_persona_plugin.ts` 的 `registerPersonaV2Plugin`，核对工具、Gateway RPC 和 Hook 的注册与启用条件。

## 按变化选择验证

语义访谈由 `src/interview/interview_state.ts`、`src/interview/interview_transitions.ts`、`src/interview/interview_prompts.ts` 和 `src/interview/drafting.ts` 定义。用 `tests/persona-interview-v2.test.mjs` 检查直输 MBTI、年龄、自定义中英文名、动态候选名与 5 维偏好复用。初始城市和迁居由 `src/contracts/home.ts` 核实，改动城市目录后运行 `tests/verified-cities.test.mjs` 对应的测试，并核对三个项目的目录一致。

- **初始化、重建与恢复**。沿 `PersonaLifecycleService` 追踪 `openKeyedStoreV2` 修订号、并发写入和工作区文件投影。检查 Agent 与工作区绑定，覆盖冲突、投影失败和恢复，避免直接修改受管档案。见 `tests/persona-store.test.mjs` 和 `tests/persona-recovery.test.mjs`。
- **跨插件演化**。从 `src/runtime/after_tool_call_effect.ts` 核实 Her 的 `timeline_transition` 结果如何被校验和去重。区分短期场景和已确认的长期变更。对失败、重复和错误 Agent 的事件验证不会误写。见 `tests/persona-evolution.test.mjs`。
- **提示注入**。核对 `before_prompt_build` 和 `src/runtime/interaction_context.ts`。私有偏好只在已验证的本人会话按需使用，不能推断主动联系授权。见 `tests/interaction-context.test.mjs` 和 `tests/interaction-preferences.test.mjs`。

插件入口、注册或持久化变化时，按 `CONTRIBUTING.md` 使用 `npm run test:integration` 验证隔离安装与 Gateway 会话。不要对真实档案执行接管或重建来测试。

## 验证宿主兼容性

- 对照 `package.json` 的 `devDependencies.openclaw`、`peerDependencies.openclaw`、`openclaw.compat.pluginApi` 和 `openclaw.build.openclawVersion`。比较锁文件、`node_modules/openclaw/package.json` 与实际 Gateway，版本不一致时按[版本核对方法](compatibility.md)处理。
- 从仓库根运行 `npm run typecheck`，让项目自身的 TypeScript 对照本地 SDK 检查真实注册入口和回调。`npm run verify` 还会构建并运行单元测试，构建会替换 `dist/`。区分编译通过、模拟调用和宿主集成结果。
- 涉及交互偏好协议时按 `CONTRIBUTING.md` 对照 `docs/protocols/interaction-preferences/v1/` 完整快照，在本仓库执行 `node docs/protocols/interaction-preferences/v1/examples/verify.mjs`。各仓库必须能独立验证，不能导入相邻项目的私有实现。
