import { commitInput, completeInterview, withSample } from "./helpers/interview.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { registerPersonaV2Plugin } = require("../dist/src/runtime/register_persona_plugin.js");
const { createInMemoryKeyedStoreV2 } = require("../dist/src/storage/keyed_store_adapter.js");
const { computePatchDigest } = require("../dist/src/contracts/patch_validator.js");
const {
  buildLegacyV120ProfileFixture,
  buildRebuildDraftFiles,
  buildValidDraftFiles,
} = await import("./helpers/persona-draft-fixture.mjs");

test("runtime hooks (before_tool_call, before_prompt_build) and /persona command recover an interrupted rebuild", async (t) => {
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
      lifecycleStore: createInMemoryKeyedStoreV2(),
      interviewStore: createInMemoryKeyedStoreV2(),
    });
    assert.ok(registeredExtension);

    // before_tool_call requires critical approval for commit & rebuild, undefined for status
    const btc = hooks.find((h) => h.name === "before_tool_call").handler;
    assert.equal(await btc({ toolName: "persona_lifecycle_status" }), undefined);

    // before_prompt_build: zero overhead on casual chat, trigger on init intent
    const bpb = hooks.find((h) => h.name === "before_prompt_build").handler;
    const ctx = { workspaceDir, agentId: "main", sessionKey: "agent:main:rt" };
    assert.equal(await bpb({ prompt: "今天天气真好" }, ctx), undefined);
    const triggerRes = await bpb({ prompt: "初始化人格" }, ctx);
    const fromHistory = await bpb({
      messages: [
        { role: "user", content: "随便聊聊" },
        { role: "user", content: [null, { type: "image" }, { text: "初始化人格" }] },
        { role: "assistant", content: "OK" },
      ],
    }, ctx);
    assert.deepEqual(fromHistory, triggerRes);
    assert.match(triggerRes.prependSystemContext, /PERSONA_INIT_TRIGGER mode=init language=zh/);

    // /persona command: status -> init -> commit -> export --sync -> doctor
    const personaCmd = commands.get("persona").handler;
    const statusBefore = JSON.parse((await personaCmd({ args: "status", agentId: "main", sessionKey: "agent:main:rt" })).text);
    assert.equal(statusBefore.managed, false);

    const initMsg = (await personaCmd({ args: "init --en", agentId: "main", sessionKey: "agent:main:rt" })).text;
    assert.match(initMsg, /Step 1/);

    const tools = toolFactories[0](ctx);
    const interview = tools.find((tool) => tool.name === "persona_interview_advance");
    assert.deepEqual(interview.parameters.properties.support_field.enum, [
      "expressiveness", "pacing", "closeness_preference", "emotional_intensity_tolerance", "first_need_when_distressed",
    ]);
    const first = await completeInterview(tools, { start: false });
    const files = withSample(buildValidDraftFiles(), first);
    const initApproval = await btc({ toolName: "persona_commit_initialization", params: commitInput(files) }, ctx);
    assert.equal(initApproval.requireApproval.severity, "critical");
    assert.deepEqual(initApproval.requireApproval.allowedDecisions, ["allow-once", "deny"]);
    assert.ok(typeof initApproval.requireApproval.timeoutReason === "string");
    await initApproval.requireApproval.onResolution("allow-once");
    const commitRes = await tools.find((tool) => tool.name === "persona_commit_initialization")
      .execute("c1", commitInput(files));
    assert.equal(commitRes.details.ok, true);
    const parsedText = JSON.parse(commitRes.content[0].text);
    assert.deepEqual(parsedText.lifecycle_event, commitRes.details.lifecycle_event);
    assert.equal(commitRes.details.lifecycle_event.protocol, "persona_lifecycle_v2");
    assert.equal(commitRes.details.lifecycle_event.action, "initialized");
    assert.equal(commitRes.details.lifecycle_event.revision, 1);
    assert.equal(commitRes.details.lifecycle_event.workspace_dir, path.resolve(workspaceDir));
    assert.equal(commitRes.details.lifecycle_event.agent_id, "main");
    assert.equal(commitRes.details.lifecycle_event.home_city, first.sample.home_city);
    assert.equal(commitRes.details.lifecycle_event.home_country, first.sample.home_country);
    assert.equal(commitRes.details.lifecycle_event.home_timezone, first.sample.home_timezone);
    assert.equal("avatar_missing" in commitRes.details.lifecycle_event, false);
    assert.equal("avatar_prompt_seed" in commitRes.details.lifecycle_event, false);
    const identityPath = path.join(workspaceDir, "IDENTITY.md");
    assert.doesNotMatch(fs.readFileSync(identityPath, "utf8"), /Avatar:/);

    const exportSync = JSON.parse((await personaCmd({ args: "export --sync", agentId: "main", sessionKey: "agent:main:rt" })).text);
    assert.equal(exportSync.ok, true);
    assert.equal(exportSync.synced_profile_markdown, true);

    const doctor = JSON.parse((await personaCmd({ args: "doctor", agentId: "main", sessionKey: "agent:main:rt" })).text);
    assert.equal(doctor.healthy, true);
    assert.equal(doctor.revision, 1);
    const toolDoctor = tools.find((tool) => tool.name === "persona_lifecycle_doctor");
    assert.deepEqual((await toolDoctor.execute("doctor", {})).details, doctor);
    const trigger = await bpb({ prompt: "初始化人格" }, ctx);
    assert.match(trigger.prependSystemContext, /PERSONA_INIT_TRIGGER mode=rebuild/);
    assert.match(trigger.prependSystemContext, /mode: "rebuild"/);

    fs.appendFileSync(identityPath, "- Avatar: assets/owned-by-user.png\n", "utf8");
    const second = await completeInterview(tools, { mode: "rebuild", human: "ENTP", name: "Clara", age: 30, closeness: "reserved" });
    const rebuildFiles = withSample(buildRebuildDraftFiles(files), second);
    rebuildFiles["IDENTITY.md"] += "- Avatar: assets/unwanted.png\n";
    const rebuild = tools.find((tool) => tool.name === "persona_rebuild_managed_profile");
    const rename = fs.renameSync;
    const fault = t.mock.method(fs, "renameSync", (source, dest) => {
      if (dest === identityPath) throw new Error("identity temporarily unavailable");
      return rename(source, dest);
    });
    const partial = (await rebuild.execute("r1", commitInput(rebuildFiles))).details;
    assert.equal(partial.code, "projection_pending", JSON.stringify(partial));
    assert.equal(partial.revision, 2);
    assert.equal(partial.lifecycle_event, undefined);
    assert.match(fs.readFileSync(identityPath, "utf8"), /owned-by-user/);
    fault.mock.restore();

    // The user can change the avatar while the approved rebuild awaits recovery.
    fs.writeFileSync(identityPath, fs.readFileSync(identityPath, "utf8").replace("owned-by-user", "latest"));
    const changedDraft = { ...rebuildFiles, "USER.md": "different" };
    const rejected = (await rebuild.execute("r2", commitInput(changedDraft))).details;
    assert.equal(rejected.code, "projection_pending");
    assert.match(fs.readFileSync(identityPath, "utf8"), /Name: Iris/);
    const rebuildRes = await rebuild.execute("r3", commitInput(rebuildFiles));
    assert.deepEqual(rebuildRes.details.written_files, ["IDENTITY.md"]);
    assert.equal(rebuildRes.details.ok, true, JSON.stringify(rebuildRes.details));
    const rebuildText = JSON.parse(rebuildRes.content[0].text);
    assert.deepEqual(rebuildText.lifecycle_event, rebuildRes.details.lifecycle_event);
    assert.equal(rebuildRes.details.lifecycle_event.protocol, "persona_lifecycle_v2");
    assert.equal(rebuildRes.details.lifecycle_event.action, "rebuilt");
    assert.equal(rebuildRes.details.lifecycle_event.revision, 2);
    assert.equal("avatar_missing" in rebuildRes.details.lifecycle_event, false);
    assert.equal("avatar_prompt_seed" in rebuildRes.details.lifecycle_event, false);
    const identity = fs.readFileSync(identityPath, "utf8");
    assert.match(identity, /Avatar: assets\/latest\.png/);
    assert.doesNotMatch(identity, /unwanted/);
    assert.match(identity, /- Age: 30/);
    assert.equal(rebuildRes.details.lifecycle_event.home_city, second.sample.home_city);
    const afterRecovery = await bpb({ prompt: "还没想好怎么说" }, {
      ...ctx, trigger: "user", sessionKey: "agent:main:main",
      memoryAudience: { kind: "owner-private", agentId: "main" }, assertMemoryAudienceCurrent() {},
    });
    assert.match(afterRecovery.prependContext, /give space/);
    assert.doesNotMatch(afterRecovery.prependContext, /Ask permission before exploring/);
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
    const legacyUser = "- Name: Lin\n- Notes:\n  - closeness_preference: reserved\n- Support reception mode:\n  - closeness_preference: proactive\n";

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
      lifecycleStore: createInMemoryKeyedStoreV2(),
      interviewStore: createInMemoryKeyedStoreV2(),
    });
    const personaCmd = commands.get("persona").handler;

    // 1. Dry run previews without mutating store
    const dryRes = JSON.parse(
      (await personaCmd({ args: "adopt --dry-run", agentId: "main", sessionKey: "agent:main:adopt" })).text,
    );
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dry_run, true);
    assert.equal("avatar_missing" in dryRes, false);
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
    assert.equal("avatar_missing" in adoptRes, false);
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
      lifecycleStore: createInMemoryKeyedStoreV2(),
      interviewStore: createInMemoryKeyedStoreV2(),
    });
    const ctx = { workspaceDir, agentId: "main", sessionKey: "agent:main:delta" };
    const tools = toolFactories[0](ctx);
    const files = withSample(buildValidDraftFiles(), await completeInterview(tools));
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
    assert.doesNotMatch(res.prependSystemContext, /PERSONA_INTERACTION_V1/);
    const owner = { ...ctx, trigger: "user", sessionKey: "agent:main:main",
      memoryAudience: { kind: "owner-private", agentId: "main" }, assertMemoryAudienceCurrent() {} };
    const current = await bpb({ prompt: "今天在忙什么" }, owner);
    assert.equal(current.prependSystemContext, res.prependSystemContext);
    assert.match(current.prependContext, /\[PERSONA_INTERACTION_V1\]/);
    assert.equal(current.prependContext.split("\n- ").length, 6);
    assert.equal(hooks.some((h) => h.name === "before_model_request"), false);
    fs.writeFileSync(path.join(workspaceDir, "USER.md"), Buffer.from([0xff]));
    assert.deepEqual(await bpb({ prompt: "今天在忙什么" }, owner), res);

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
        lifecycleStore: createInMemoryKeyedStoreV2(),
        interviewStore: createInMemoryKeyedStoreV2(),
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
      lifecycleStore: createInMemoryKeyedStoreV2(),
      interviewStore: createInMemoryKeyedStoreV2(),
    });
    const personaCmd = commands.get("persona").handler;
    const sk = "agent:main:edge";
    const workspaceKey = runtime.stateStore.scopeKey(workspaceDir);

    // Interview: decline overwrite clears session; cancel clears session; validation errors
    await runtime.interviewManager.advance(sk, { action: "start", mode: "rebuild", workspaceKey, existingTargets: ["SOUL.md"] });
    assert.equal(ext.project({ sessionKey: sk })?.step, 0);
    api.config.agents.defaults.workspace = path.join(workspaceDir, "changed");
    assert.equal(ext.project({ sessionKey: sk }), undefined);
    api.config.agents.defaults.workspace = workspaceDir;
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
