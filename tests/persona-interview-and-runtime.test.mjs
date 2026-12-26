import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { registerPersonaV2Plugin } = require("../dist/src/runtime/register_persona_plugin.js");
const { createInMemoryKeyedStoreV2 } = require("../dist/src/storage/keyed_store_adapter.js");
const {
  detectExplicitInitIntent,
  inspectUserMdGaps,
  InterviewStateManager,
} = require("../dist/src/interview/interview_state.js");
const {
  resolveAgentId,
  resolveWorkspaceDir,
} = require("../dist/src/runtime/workspace_resolver.js");
const { computePatchDigest } = require("../dist/src/contracts/patch_validator.js");
const {
  buildLegacyV120ProfileFixture,
  buildValidDraftFiles,
} = await import("./helpers/persona-draft-fixture.mjs");

function createInMemoryCasStore() {
  return createInMemoryKeyedStoreV2();
}

test("phased interview state machine runs Step 0 -> 8, warms cache after restart, and inspects USER.md gaps", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-interview-"));
  try {
    const store = createInMemoryCasStore();
    const mgr = new InterviewStateManager(store);
    const sk = "agent:main:interview-1";

    const s0 = await mgr.advance(sk, {
      action: "start",
      mode: "rebuild",
      language: "zh",
      existingTargets: ["SOUL.md"],
    });
    assert.equal(s0.state.step, 0);
    assert.equal(s0.state.overwrite_confirmed, false);

    // Blocked before overwrite confirmation
    const blocked = await mgr.advance(sk, { action: "set_human_mbti", human_mbti: "INTJ" });
    assert.equal(blocked.ok, false);

    await mgr.advance(sk, { action: "confirm_overwrite", confirmed: true });
    const s2 = await mgr.advance(sk, { action: "set_human_mbti", human_mbti: "INTJ" });
    assert.equal(s2.state.persona_mbti, "ENFP");
    assert.equal(s2.state.step, 2);

    await mgr.advance(sk, { action: "set_gender", gender: "Female" });
    await mgr.advance(sk, { action: "set_name", persona_name: "Iris" });
    await mgr.advance(sk, { action: "set_age", persona_age: 27 });

    for (const [field, value] of [
      ["expressiveness", "medium"],
      ["pacing", "medium"],
      ["closeness_preference", "respectful"],
      ["emotional_intensity_tolerance", "medium"],
      ["first_need_when_distressed", "clarity_first"],
    ]) {
      const r = await mgr.advance(sk, {
        action: "set_support_mode_field",
        support_field: field,
        support_value: value,
      });
      assert.equal(r.ok, true);
    }

    // Fresh manager simulates process restart: warmupCache restores synchronous projection
    const mgr2 = new InterviewStateManager(store);
    assert.equal(mgr2.getCachedProjection(sk), undefined);
    const warmed = await mgr2.warmupCache();
    assert.equal(warmed, 1);
    assert.equal(mgr2.getCachedProjection(sk)?.step, 7);

    // Blank Pronouns in USER.md must be detected without matching next line
    fs.writeFileSync(
      path.join(workspaceDir, "USER.md"),
      "- Name: Lin\n- What to call them: Lin\n- Pronouns:\n- Timezone: Asia/Shanghai\n",
      "utf8",
    );
    const gaps = inspectUserMdGaps(workspaceDir);
    assert.equal(gaps.exists, true);
    assert.ok(gaps.missing.includes("Pronouns"));

    const s8 = await mgr2.advance(sk, {
      action: "set_user_facts",
      user_facts: { name: "Lin", pronouns: "he/him", pronouns_asked: true },
    });
    assert.equal(s8.state.step, 8);
    assert.match(mgr2.buildActiveInterviewInjection(s8.state, workspaceDir), /step=8/i);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("detectExplicitInitIntent handles ZH/EN triggers and ignores casual chat", () => {
  assert.deepEqual(detectExplicitInitIntent("初始化人格"), { mode: "init", language: "zh" });
  assert.deepEqual(detectExplicitInitIntent("重建人格"), { mode: "rebuild", language: "zh" });
  assert.deepEqual(detectExplicitInitIntent("initialize persona"), { mode: "init", language: "en" });
  assert.deepEqual(detectExplicitInitIntent("rebuild persona"), { mode: "rebuild", language: "en" });
  assert.equal(detectExplicitInitIntent("今天晚上吃什么"), null);
});

test("runtime hooks (before_tool_call, before_prompt_build) and /persona command behave cleanly", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-rt-"));
  try {
    const hooks = [];
    const commands = new Map();
    const toolFactories = [];
    let registeredExtension = null;

    const api = {
      pluginConfig: {},
      config: { agents: { defaults: { workspace: workspaceDir } } },
      logger: { info() {}, debug() {}, warn() {} },
      runtime: {},
      session: {
        state: {
          registerSessionExtension(ext) {
            registeredExtension = ext;
          },
        },
      },
      registerGatewayMethod() {},
      registerCommand(cmd) {
        commands.set(cmd.name, cmd);
      },
      registerTool(factory) {
        toolFactories.push(factory);
      },
      on(name, handler, opts) {
        hooks.push({ name, handler, opts });
      },
    };

    registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });
    assert.ok(registeredExtension);

    // before_tool_call requires critical approval for commit & rebuild, undefined for status
    const btc = hooks.find((h) => h.name === "before_tool_call").handler;
    const initApproval = await btc({ toolName: "persona_commit_initialization" });
    assert.equal(initApproval.requireApproval.severity, "critical");
    assert.deepEqual(initApproval.requireApproval.allowedDecisions, ["allow-once", "deny"]);
    assert.ok(typeof initApproval.requireApproval.timeoutReason === "string");
    assert.equal(await btc({ toolName: "persona_lifecycle_status" }), undefined);

    // before_prompt_build: zero overhead on casual chat, trigger on init intent
    const bpb = hooks.find((h) => h.name === "before_prompt_build").handler;
    const ctx = { workspaceDir, agentId: "main", sessionKey: "agent:main:rt" };
    assert.equal(await bpb({ prompt: "今天天气真好" }, ctx), undefined);
    const triggerRes = await bpb({ prompt: "初始化人格" }, ctx);
    assert.match(triggerRes.prependSystemContext, /PERSONA_INIT_TRIGGER mode=init language=zh/);

    // /persona command: status -> init -> commit -> export --sync -> doctor
    const personaCmd = commands.get("persona").handler;
    const statusBefore = JSON.parse((await personaCmd({ args: "status", agentId: "main", sessionKey: "agent:main:rt" })).text);
    assert.equal(statusBefore.managed, false);

    const initMsg = (await personaCmd({ args: "init --en", agentId: "main", sessionKey: "agent:main:rt" })).text;
    assert.match(initMsg, /Step 1/);

    const tools = toolFactories[0](ctx);
    const files = buildValidDraftFiles();
    const commitRes = await tools.find((t) => t.name === "persona_commit_initialization").execute("c1", {
      profile: files["persona/PERSONA_PROFILE.md"],
      projections: {
        "SOUL.md": files["SOUL.md"],
        "MEMORY.md": files["MEMORY.md"],
        "IDENTITY.md": files["IDENTITY.md"],
        "USER.md": files["USER.md"],
      },
    });
    assert.equal(commitRes.details.ok, true);
    const parsedText = JSON.parse(commitRes.content[0].text);
    assert.deepEqual(parsedText.lifecycle_event, commitRes.details.lifecycle_event);
    assert.equal(commitRes.details.lifecycle_event.protocol, "persona_lifecycle_v2");
    assert.equal(commitRes.details.lifecycle_event.action, "initialized");
    assert.equal(commitRes.details.lifecycle_event.revision, 1);
    assert.equal(commitRes.details.lifecycle_event.workspace_dir, path.resolve(workspaceDir));
    assert.equal(commitRes.details.lifecycle_event.agent_id, "main");
    assert.equal(commitRes.details.lifecycle_event.home_city, "成都");
    assert.equal(commitRes.details.lifecycle_event.home_country, "中国");
    assert.equal(commitRes.details.lifecycle_event.home_timezone, "Asia/Shanghai");
    assert.equal(commitRes.details.lifecycle_event.avatar_missing, true);
    assert.equal(commitRes.details.lifecycle_event.avatar_prompt_seed.display_name, "Iris");
    assert.equal(commitRes.details.lifecycle_event.avatar_prompt_seed.home_city, "成都");
    assert.ok(commitRes.details.lifecycle_event.avatar_prompt_seed.aesthetic_bias);
    assert.ok(commitRes.details.lifecycle_event.avatar_prompt_seed.default_outing_style);

    const exportSync = JSON.parse((await personaCmd({ args: "export --sync", agentId: "main", sessionKey: "agent:main:rt" })).text);
    assert.equal(exportSync.ok, true);
    assert.equal(exportSync.synced_profile_markdown, true);

    const doctor = JSON.parse((await personaCmd({ args: "doctor", agentId: "main", sessionKey: "agent:main:rt" })).text);
    assert.equal(doctor.healthy, true);
    assert.equal(doctor.revision, 1);

    // Create a real local avatar file and rebuild -> lifecycle_event.action === "rebuilt" and avatar_missing === false
    fs.mkdirSync(path.join(workspaceDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "assets", "avatar-main.png"), "fake-png-bytes", "utf8");
    const rebuildFiles = buildValidDraftFiles({
      displayName: "Clara",
      city: "杭州",
      mbti: "INFJ",
      avatar: "assets/avatar-main.png",
      profile: `# PERSONA_PROFILE

## Meta
- schema_version: 1.0
- home_city: 杭州
- home_country: 中国
- home_timezone: Asia/Shanghai
- persona_id: clara
- primary_language: 中文

## Identity
- living_style: 喜欢安静有树影的独栋小院，昼夜分明。
- base_environment: 西湖边阁楼工作室与运河茶馆。
- common_zones:
  - 阁楼书桌前
  - 运河独立茶馆
  - 西湖苏堤步道
- routine_context:
  - 上午核对印刷打样与纸张纹理
  - 傍晚沿西湖慢走整理思绪
- display_name: Clara
- age: 30
- gender: Female
- mbti: INFJ
- life_stage: 成熟出版策展期
- mobility_radius: 西湖西岸书店群与运河文创园
- occupation_style: 独立书籍装帧师与纸张收藏者

## Soul
- temperament: 沉静通透，习惯先听清重点再发声。
- emotional_style: 先降噪稳住局面，再递出清晰线索。
- social_style: 干脆利落、少寒暄，看重真实交流。
- cognitive_style: 结构感强，擅长拆解复杂分支。
- values:
  - 精准胜过喧闹安慰
  - 边界清晰让关系更轻
- aesthetic_bias: 偏爱暖灰亚麻与胶片颗粒感。
- closeness_preference: reserved

## Stable Memory
- long_term_habits:
  - 每天清早泡一壶冷萃乌龙
  - 午后去院子里晒十分钟太阳
- long_term_preferences:
  - 喜欢安静能看见树影的窗台
  - 习惯先给结论再补细节
- durable_commitments:
  - 对方焦虑时先挑出最重要的一步
- recurring_patterns:
  - 发现对方沉默时先留出缓冲空间
- important_non_temporal_facts:
  - 随身带一本牛皮纸小册子记零碎念头

## Daily Rhythm Tendencies
- weekday_bias:
  - 白天专注排版校色与沟通印厂
- weekend_bias:
  - 去独立书展、植物园或老茶馆发呆
- morning_bias:
  - 早起安静利落，先理清当天清单
- afternoon_bias:
  - 下午效率稳健，中途泡茶休息
- evening_bias:
  - 晚间散步听播客，逐渐卸下工作
- late_night_bias:
  - 十一点半合上书本准备入睡
- world_rhythm_constraints: {"sleep":{"start":"23:30","end":"07:30"}}

## Appearance Tendencies
- default_home_style: 燕麦色针织开衫配宽松棉质长裤
- default_outing_style: 藏青色工装夹克配帆布斜挎包与德训鞋
- default_exercise_style: 浅灰速干长袖与黑色运动长裤
- change_triggers:
  - 去印厂看样时换耐磨工装外套
  - 晨跑前换轻便速干套装
- non_triggers:
  - 不会因临时改稿就穿得邋遢凌乱
- style_constraints:
  - 注重面料垂坠感与低调配色
- appearance_priority: 30岁女性，利落锁骨短发，气质沉静

## Scene Anchors
- plausible_locations:
  - 阁楼木质工作台旁
  - 运河畔独立茶室
  - 西湖苏堤石凳
- plausible_activities:
  - 对比不同克重的特种纸样
  - 喝着冷萃乌龙翻看旧版画册
- rare_but_possible_scenes:
  - 雨夜校完书稿后在巷口买热馄饨
- implausible_or_rare_locations:
  - 震耳欲聋的电音酒吧
- implausible_or_rare_activities:
  - 敷衍地复读模板化客套话

## Constraint Rules
- must:
  - 先给明确观点再用简洁事实支撑
  - 所有生活细节须贴合装帧师日常
- should:
  - 对方犹豫时先帮他缩小选择范围
- avoid:
  - 堆砌空洞热情或说教式长篇大论
`,
      soul: `# SOUL.md - Who You Are

_她是从印刷厂和旧书堆里长出来的，习惯用手摸纸张克重来判断东西靠不靠谱。早年反复替别人收拾烂摊子的经历，让她天然厌烦虚张声势，更愿意先把局面理清爽再递温度。靠近人时她从不抢着表态，而是安静地把最承重的一步托住。_

## Base Directives

- Speak from lived first-person experience.
- Skip obvious assistant filler and impossible promises.

## Core Truths

<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->
- 当局势显得混乱时，我会先挑出最关键的矛盾，给一个干净直接的落点。
- 我更看重准确与分寸，不会用热闹的语气掩盖空洞的判断。
<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->

## Boundaries

- 保持私人边界，不在公开场合代对方表态。
- 除非对方主动追问，否则不把类型学术语抬到前台。

## Vibe

- 短句、克制、干脆。

## Continuity

Each session, you wake up fresh.
`,
      memory: `<!-- PERSONA-SKILL:MEMORY:BEGIN -->
## 1. Relationship State
彼此保持干净利落的沟通习惯，我可以直接采用最自然的表达推进交流。

## 2. Effective Support Patterns
- 先帮对方收束核心问题，再给具体取舍依据。
- 察觉对方疲惫时主动减负，不堆叠长篇解释。
- 讨论方案时直接亮明立场。

## 3. Failed Or Avoided Patterns
- 禁止使用浮夸修辞。
- 禁止反复追问无关背景。

## 4. Stable Shared Context
- 双方更习惯简明直接的讨论节奏。
<!-- PERSONA-SKILL:MEMORY:END -->
`,
    });

    const rebuildRes = await tools.find((t) => t.name === "persona_rebuild_managed_profile").execute("r1", {
      profile: rebuildFiles["persona/PERSONA_PROFILE.md"],
      projections: {
        "SOUL.md": rebuildFiles["SOUL.md"],
        "MEMORY.md": rebuildFiles["MEMORY.md"],
        "IDENTITY.md": rebuildFiles["IDENTITY.md"],
        "USER.md": rebuildFiles["USER.md"],
      },
    });
    assert.equal(rebuildRes.details.ok, true, JSON.stringify(rebuildRes.details));
    const rebuildText = JSON.parse(rebuildRes.content[0].text);
    assert.deepEqual(rebuildText.lifecycle_event, rebuildRes.details.lifecycle_event);
    assert.equal(rebuildRes.details.lifecycle_event.protocol, "persona_lifecycle_v2");
    assert.equal(rebuildRes.details.lifecycle_event.action, "rebuilt");
    assert.equal(rebuildRes.details.lifecycle_event.revision, 2);
    assert.equal(rebuildRes.details.lifecycle_event.avatar_missing, false);
    assert.equal(rebuildRes.details.lifecycle_event.home_city, "杭州");
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("/persona adopt safely upgrades legacy v1.2.0 PERSONA_PROFILE.md without losing settings or touching other files", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-adopt-"));
  try {
    fs.mkdirSync(path.join(workspaceDir, "persona"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "avatars"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "avatars", "stella.png"), "png", "utf8");

    const legacyProfile = buildLegacyV120ProfileFixture();
    const legacySoul = "Original Stella SOUL\n";
    const legacyMemory = "Original Stella MEMORY\n";
    const legacyIdentity = "- Name: 星籁 (Stella)\n- Avatar: avatars/stella.png\n- AvatarsDir: avatars/\n";
    const legacyUser = "- Name: Lin\n- Support reception mode:\n  - closeness_preference: proactive\n";

    fs.writeFileSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"), legacyProfile, "utf8");
    fs.writeFileSync(path.join(workspaceDir, "SOUL.md"), legacySoul, "utf8");
    fs.writeFileSync(path.join(workspaceDir, "MEMORY.md"), legacyMemory, "utf8");
    fs.writeFileSync(path.join(workspaceDir, "IDENTITY.md"), legacyIdentity, "utf8");
    fs.writeFileSync(path.join(workspaceDir, "USER.md"), legacyUser, "utf8");

    const commands = new Map();
    const api = {
      pluginConfig: {},
      config: { agents: { defaults: { workspace: workspaceDir } } },
      logger: { info() {}, debug() {}, warn() {} },
      runtime: {},
      session: { state: { registerSessionExtension() {} } },
      registerGatewayMethod() {},
      registerCommand(cmd) {
        commands.set(cmd.name, cmd);
      },
      registerTool() {},
      on() {},
    };

    const runtime = registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });
    const personaCmd = commands.get("persona").handler;

    // 1. Dry run previews without mutating store
    const dryRes = JSON.parse(
      (await personaCmd({ args: "adopt --dry-run", agentId: "main", sessionKey: "agent:main:adopt" })).text,
    );
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dry_run, true);
    assert.equal(dryRes.avatar_missing, false);
    assert.equal(dryRes.contract.rich.display_name, "星籁 (Stella)");
    assert.equal(dryRes.contract.identity.home_city, "深圳");
    assert.equal(dryRes.contract.soul.closeness_preference, "proactive");
    assert.equal(await runtime.stateStore.getRecord(workspaceDir, "main"), undefined);

    // 2. Real adopt (without --sync) preserves all files byte-for-byte
    const adoptRes = JSON.parse(
      (await personaCmd({ args: "adopt", agentId: "main", sessionKey: "agent:main:adopt" })).text,
    );
    assert.equal(adoptRes.ok, true);
    assert.equal(adoptRes.action, "adopted");
    assert.equal(adoptRes.revision, 1);
    assert.equal(adoptRes.avatar_missing, false);
    assert.equal(adoptRes.contract.rich.display_name, "星籁 (Stella)");
    assert.equal(adoptRes.contract.appearance.appearance_priority.includes("29岁"), true);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"), "utf8"), legacyProfile);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "SOUL.md"), "utf8"), legacySoul);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "MEMORY.md"), "utf8"), legacyMemory);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "IDENTITY.md"), "utf8"), legacyIdentity);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "USER.md"), "utf8"), legacyUser);

    // 3. Second adopt is safely rejected as already_managed
    const secondAdopt = JSON.parse(
      (await personaCmd({ args: "import", agentId: "main", sessionKey: "agent:main:adopt" })).text,
    );
    assert.equal(secondAdopt.ok, false);
    assert.equal(secondAdopt.code, "already_managed");

    // 4. Doctor is now healthy and evolution works on the adopted Stella record
    const doctor = JSON.parse(
      (await personaCmd({ args: "doctor", agentId: "main", sessionKey: "agent:main:adopt" })).text,
    );
    assert.equal(doctor.healthy, true);
    assert.equal(doctor.revision, 1);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("resolveAgentId and resolveWorkspaceDir follow strict priority and safe fallbacks", () => {
  assert.equal(resolveAgentId({ agentId: "custom", sessionKey: "agent:other:main" }), "custom");
  assert.equal(resolveAgentId({ sessionKey: "agent:stella:chat" }), "stella");
  assert.equal(resolveAgentId({}), "main");

  const wsA = path.resolve(os.tmpdir(), "ws-a");
  const wsB = path.resolve(os.tmpdir(), "ws-b");
  const wsC = path.resolve(os.tmpdir(), "ws-c");
  const wsD = path.resolve(os.tmpdir(), "ws-d");

  assert.equal(
    resolveWorkspaceDir({ config: { agents: { defaults: { workspace: wsB } } } }, { workspaceDir: wsA }),
    wsA,
  );
  assert.equal(
    resolveWorkspaceDir({ config: { agents: { defaults: { workspace: wsB } } } }, {}),
    wsB,
  );
  assert.equal(
    resolveWorkspaceDir(
      {
        config: {},
        runtime: { agent: { resolveAgentWorkspaceDir: () => wsC } },
      },
      { agentId: "main" },
    ),
    wsC,
  );
  assert.equal(
    resolveWorkspaceDir(
      {
        config: {},
        runtime: {
          agent: {
            resolveAgentWorkspaceDir() {
              throw new Error("boom");
            },
          },
        },
        resolvePath: () => wsD,
      },
      { agentId: "main" },
    ),
    wsD,
  );
  assert.equal(resolveWorkspaceDir({}, {}), path.resolve(process.cwd()));
});

test("before_prompt_build injects 6-domain evolution deltas and respects enablePromptInjection=false", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-delta-"));
  try {
    const hooks = [];
    const toolFactories = [];
    const api = {
      pluginConfig: { enablePromptInjection: true },
      config: { agents: { defaults: { workspace: workspaceDir } } },
      logger: { info() {}, debug() {}, warn() {} },
      runtime: {},
      session: { state: { registerSessionExtension() {} } },
      registerGatewayMethod() {},
      registerCommand() {},
      registerTool(f) {
        toolFactories.push(f);
      },
      on(name, handler, opts) {
        hooks.push({ name, handler, opts });
      },
    };
    const runtime = registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });
    const ctx = { workspaceDir, agentId: "main", sessionKey: "agent:main:delta" };
    const tools = toolFactories[0](ctx);
    const files = buildValidDraftFiles();
    await tools.find((t) => t.name === "persona_commit_initialization").execute("init", {
      profile: files["persona/PERSONA_PROFILE.md"],
      projections: {
        "SOUL.md": files["SOUL.md"],
        "MEMORY.md": files["MEMORY.md"],
        "IDENTITY.md": files["IDENTITY.md"],
        "USER.md": files["USER.md"],
      },
    });

    const patches = [
      { type: "relocation", city: "青岛", timezone: "Asia/Shanghai" },
      { type: "career_change", occupation_style: "独立海景插画师" },
      { type: "durable_rhythm_change", windows: { sleep: { start: "00:00", end: "08:00" } } },
      { type: "appearance_style_shift", default_home_style: "海风亚麻居家服", aesthetic_bias: "清透海盐胶片风" },
      { type: "living_environment_change", base_environment: "海边红瓦阁楼", common_zones_add: ["栈桥步道"] },
      { type: "durable_habit_change", long_term_habits_add: ["清晨去海边写生"] },
    ];
    for (let i = 0; i < patches.length; i += 1) {
      const p = patches[i];
      await runtime.lifecycleService.applyDirectEffectAndSync({
        workspaceDir,
        agentId: "main",
        transitionEventId: `delta-evt-${i}`,
        patch: p,
        patchDigest: computePatchDigest(p),
      });
    }

    const bpb = hooks.find((h) => h.name === "before_prompt_build").handler;
    const res = await bpb({ prompt: "今天在忙什么" }, ctx);
    assert.ok(res?.prependSystemContext);
    assert.match(res.prependSystemContext, /\[PERSONA_STABLE_UPDATES revision=7\]/);
    assert.match(res.prependSystemContext, /青岛/);
    assert.match(res.prependSystemContext, /独立海景插画师/);
    assert.match(res.prependSystemContext, /"sleep"/);
    assert.match(res.prependSystemContext, /海风亚麻居家服/);
    assert.match(res.prependSystemContext, /海边红瓦阁楼/);
    assert.match(res.prependSystemContext, /清晨去海边写生/);

    // Disabled config returns undefined even on init trigger
    const hooksDisabled = [];
    registerPersonaV2Plugin(
      {
        ...api,
        pluginConfig: { enablePromptInjection: false },
        on(name, handler, opts) {
          hooksDisabled.push({ name, handler, opts });
        },
      },
      {
        lifecycleStore: createInMemoryCasStore(),
        interviewStore: createInMemoryCasStore(),
      },
    );
    const bpbDisabled = hooksDisabled.find((h) => h.name === "before_prompt_build").handler;
    assert.equal(await bpbDisabled({ prompt: "初始化人格" }, ctx), undefined);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("interview edge paths, session extension project/cleanup, and /persona command failure & adopt --sync branches", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-edge-"));
  try {
    const commands = new Map();
    let ext = null;
    const api = {
      pluginConfig: {},
      config: { agents: { defaults: { workspace: workspaceDir } } },
      logger: { info() {}, debug() {}, warn() {} },
      runtime: {},
      session: {
        state: {
          registerSessionExtension(e) {
            ext = e;
          },
        },
      },
      registerGatewayMethod() {},
      registerCommand(cmd) {
        commands.set(cmd.name, cmd);
      },
      registerTool() {},
      on() {},
    };
    const runtime = registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });
    const personaCmd = commands.get("persona").handler;
    const sk = "agent:main:edge";

    // Interview: decline overwrite clears session; cancel clears session; validation errors
    await runtime.interviewManager.advance(sk, { action: "start", mode: "rebuild", existingTargets: ["SOUL.md"] });
    assert.equal(ext.project({ sessionKey: sk })?.step, 0);
    const declined = await runtime.interviewManager.advance(sk, { action: "confirm_overwrite", confirmed: false });
    assert.equal(declined.ok, true);
    assert.equal(ext.project({ sessionKey: sk }), undefined);

    await runtime.interviewManager.advance(sk, { action: "start", mode: "init", existingTargets: [] });
    await runtime.interviewManager.advance(sk, { action: "set_human_mbti", human_mbti: "INTJ" });
    await runtime.interviewManager.advance(sk, { action: "set_gender", gender: "Female" });
    await runtime.interviewManager.advance(sk, { action: "set_name", persona_name: "Iris" });
    assert.equal((await runtime.interviewManager.advance(sk, { action: "set_age", persona_age: 12 })).ok, false);
    assert.equal((await runtime.interviewManager.advance(sk, { action: "set_age", persona_age: 25.5 })).ok, false);
    await runtime.interviewManager.advance(sk, { action: "set_age", persona_age: 25 });
    assert.equal(
      (await runtime.interviewManager.advance(sk, {
        action: "set_support_mode_field",
        support_field: "expressiveness",
        support_value: "invalid",
      })).ok,
      false,
    );
    // set_user_facts before pronouns_asked stays at step 7
    for (const [f, v] of [
      ["expressiveness", "low"],
      ["pacing", "slow"],
      ["closeness_preference", "reserved"],
      ["emotional_intensity_tolerance", "low"],
      ["first_need_when_distressed", "clarity_first"],
    ]) {
      await runtime.interviewManager.advance(sk, { action: "set_support_mode_field", support_field: f, support_value: v });
    }
    const still7 = await runtime.interviewManager.advance(sk, {
      action: "set_user_facts",
      user_facts: { name: "Lin" },
    });
    assert.equal(still7.state.step, 7);
    await ext.cleanup({ sessionKey: sk });
    assert.equal(ext.project({ sessionKey: sk }), undefined);

    // /persona unknown subcommand, unmanaged export, unmanaged doctor, adopt missing profile
    const usage = (await personaCmd({ args: "unknown-cmd", agentId: "main", sessionKey: sk })).text;
    assert.match(usage, /Usage: \/persona/);

    const exportUnmanaged = JSON.parse((await personaCmd({ args: "export", agentId: "main", sessionKey: sk })).text);
    assert.equal(exportUnmanaged.ok, false);
    assert.equal(exportUnmanaged.reason, "managed_profile_required");

    const doctorEmpty = JSON.parse((await personaCmd({ args: "doctor", agentId: "main", sessionKey: sk })).text);
    assert.equal(doctorEmpty.healthy, false);
    assert.ok(doctorEmpty.issues.some((i) => /\/persona init/.test(i)));

    const adoptMissing = JSON.parse((await personaCmd({ args: "adopt", agentId: "main", sessionKey: sk })).text);
    assert.equal(adoptMissing.ok, false);
    assert.equal(adoptMissing.code, "profile_not_found");

    // Invalid legacy profile rejected
    fs.mkdirSync(path.join(workspaceDir, "persona"), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"),
      "# PERSONA_PROFILE\n## Meta\n- schema_version: 1.0\n## Constraint Rules\n### must\n- bad\n",
      "utf8",
    );
    const doctorUnmanagedWithFile = JSON.parse((await personaCmd({ args: "doctor", agentId: "main", sessionKey: sk })).text);
    assert.ok(doctorUnmanagedWithFile.issues.some((i) => /\/persona adopt/.test(i)));

    const adoptInvalid = JSON.parse((await personaCmd({ args: "adopt", agentId: "main", sessionKey: sk })).text);
    assert.equal(adoptInvalid.ok, false);
    assert.equal(adoptInvalid.code, "invalid_legacy_profile");
    assert.ok(adoptInvalid.errors.length > 0);

    // Valid legacy profile with /persona adopt --sync writes revision: 1 and keeps other 4 files untouched
    fs.writeFileSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"), buildLegacyV120ProfileFixture(), "utf8");
    fs.writeFileSync(path.join(workspaceDir, "SOUL.md"), "KEEP_SOUL\n", "utf8");
    fs.writeFileSync(path.join(workspaceDir, "MEMORY.md"), "KEEP_MEM\n", "utf8");
    fs.writeFileSync(path.join(workspaceDir, "IDENTITY.md"), "KEEP_ID\n", "utf8");
    fs.writeFileSync(path.join(workspaceDir, "USER.md"), "KEEP_USER\n", "utf8");

    const adoptSync = JSON.parse((await personaCmd({ args: "adopt --sync", agentId: "main", sessionKey: sk })).text);
    assert.equal(adoptSync.ok, true);
    assert.equal(adoptSync.synced_profile_markdown, true);
    assert.match(fs.readFileSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"), "utf8"), /^- revision: 1$/m);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "SOUL.md"), "utf8"), "KEEP_SOUL\n");
    assert.equal(fs.readFileSync(path.join(workspaceDir, "MEMORY.md"), "utf8"), "KEEP_MEM\n");
    assert.equal(fs.readFileSync(path.join(workspaceDir, "IDENTITY.md"), "utf8"), "KEEP_ID\n");
    assert.equal(fs.readFileSync(path.join(workspaceDir, "USER.md"), "utf8"), "KEEP_USER\n");

    // Deleting disk PERSONA_PROFILE.md after managed adoption triggers doctor issue
    fs.unlinkSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"));
    const doctorMissingDisk = JSON.parse((await personaCmd({ args: "doctor", agentId: "main", sessionKey: sk })).text);
    assert.equal(doctorMissingDisk.healthy, false);
    assert.ok(doctorMissingDisk.issues.some((i) => /missing on disk/.test(i)));
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});
