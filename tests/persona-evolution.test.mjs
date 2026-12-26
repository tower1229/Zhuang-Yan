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
  computePatchDigest,
  stableJson,
  validatePersonaPatchV1,
  validateWorldRhythmConstraints,
} = require("../dist/src/contracts/patch_validator.js");
const { buildValidDraftFiles } = await import("./helpers/persona-draft-fixture.mjs");

function createInMemoryCasStore() {
  return createInMemoryKeyedStoreV2();
}

function createMockPluginApi(workspaceDir) {
  const hooks = [];
  const gatewayMethods = new Map();
  const toolFactories = [];
  const warnings = [];
  const api = {
    pluginConfig: {},
    config: { agents: { defaults: { workspace: workspaceDir } } },
    logger: {
      info() {},
      debug() {},
      warn(msg) {
        warnings.push(String(msg));
      },
    },
    runtime: {},
    session: { state: { registerSessionExtension() {} } },
    registerGatewayMethod(name, handler, meta) {
      gatewayMethods.set(name, { handler, meta });
    },
    registerCommand() {},
    registerTool(factory) {
      toolFactories.push(factory);
    },
    on(name, handler, opts) {
      hooks.push({ name, handler, opts });
    },
  };
  return { api, hooks, gatewayMethods, toolFactories, warnings };
}

async function seedManagedWorkspace(toolFactories, workspaceDir) {
  const tools = toolFactories[0]({ workspaceDir, agentId: "main", sessionKey: "agent:main:test" });
  const commit = tools.find((t) => t.name === "persona_commit_initialization");
  const files = buildValidDraftFiles();
  const res = await commit.execute("seed-1", {
    profile: files["persona/PERSONA_PROFILE.md"],
    projections: {
      "SOUL.md": files["SOUL.md"],
      "MEMORY.md": files["MEMORY.md"],
      "IDENTITY.md": files["IDENTITY.md"],
      "USER.md": files["USER.md"],
    },
  });
  assert.equal(res.details.ok, true, JSON.stringify(res.details));
  assert.equal(res.details.revision, 1);
}

test("Gateway RPC handles all 6 closed patches, idempotency, guards, and unlocked MEMORY/IDENTITY coexistence", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-rpc-"));
  try {
    const { api, gatewayMethods, toolFactories } = createMockPluginApi(workspaceDir);
    const runtime = registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });
    assert.ok(gatewayMethods.has("persona.contract.get"));
    assert.ok(gatewayMethods.has("persona.effect.prepare"));
    assert.ok(gatewayMethods.has("persona.effect.commit"));

    await seedManagedWorkspace(toolFactories, workspaceDir);

    // Mutate IDENTITY.md (Stella-Selfie Avatar:) and MEMORY.md (OpenClaw runtime)
    const idPath = path.join(workspaceDir, "IDENTITY.md");
    fs.writeFileSync(
      idPath,
      fs.readFileSync(idPath, "utf8").replace(/^- Avatar:.*$/m, "- Avatar: avatars/live.png\n- AvatarsDir: avatars/"),
      "utf8",
    );
    fs.appendFileSync(path.join(workspaceDir, "MEMORY.md"), "\n- Unlocked runtime memory\n", "utf8");

    const got1 = await runtime.rpcHandlers.handleContractGet({ workspaceDir });
    assert.equal(got1.managed, true);
    assert.equal(got1.revision, 1);
    assert.deepEqual(got1.capabilities.transports, ["after_tool_call", "gateway_rpc"]);
    assert.equal(got1.capabilities.after_tool_call_protocol, "after_tool_call_v2");
    assert.deepEqual(got1.capabilities.allowed_change_types, [
      "relocation",
      "career_change",
      "durable_rhythm_change",
      "appearance_style_shift",
      "living_environment_change",
      "durable_habit_change",
    ]);

    // 1. relocation
    const prep1 = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-reloc-1",
      patch: { type: "relocation", city: "杭州", timezone: "Asia/Shanghai" },
    });
    assert.equal(prep1.status, "prepared");
    const commit1 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep1.receipt_id,
      transition_event_id: "rpc-reloc-1",
      patch_digest: prep1.patch_digest,
    });
    assert.equal(commit1.status, "committed");
    assert.equal(commit1.revision, 2);
    assert.match(fs.readFileSync(idPath, "utf8"), /^- City: 杭州$/m);
    assert.match(fs.readFileSync(idPath, "utf8"), /^- Avatar: avatars\/live\.png$/m);

    // Idempotent retry
    const retry1 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep1.receipt_id,
      transition_event_id: "rpc-reloc-1",
      patch_digest: prep1.patch_digest,
    });
    assert.equal(retry1.status, "committed");
    assert.equal(retry1.idempotent, true);
    assert.equal(retry1.revision, 2);

    // 2. career_change
    const prep2 = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-career-1",
      patch: { type: "career_change", occupation_style: "独立视觉策展人" },
    });
    const commit2 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep2.receipt_id,
      transition_event_id: "rpc-career-1",
      patch_digest: prep2.patch_digest,
    });
    assert.equal(commit2.revision, 3);
    assert.equal(commit2.contract.identity.occupation_style, "独立视觉策展人");

    // 3. durable_rhythm_change (including exercise & errands)
    const prep3 = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-rhythm-1",
      patch: {
        type: "durable_rhythm_change",
        windows: {
          sleep: { start: "01:00", end: "09:00" },
          work_or_study: [{ start: "10:00", end: "18:00" }],
          exercise: { start: "18:30", end: "19:30" },
          errands: { start: "16:00", end: "17:00" },
        },
      },
    });
    const commit3 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep3.receipt_id,
      transition_event_id: "rpc-rhythm-1",
      patch_digest: prep3.patch_digest,
    });
    assert.equal(commit3.revision, 4);

    // 4. appearance_style_shift
    const prep4 = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-appearance-1",
      patch: {
        type: "appearance_style_shift",
        default_home_style: "  米白色华夫格家居套装  ",
        default_outing_style: "浅杏色风衣配直筒牛仔裤",
        default_exercise_style: "燕麦色针织运动背心",
        aesthetic_bias: "暖阳自然胶片感",
        style_constraints_add: [" 避免沉闷全黑 ", "避免沉闷全黑", "保留自然材质"],
        style_constraints_remove: ["保持清爽松弛与自然质感，不堆砌夸张装饰"],
      },
    });
    assert.equal(prep4.status, "prepared");
    const commit4 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep4.receipt_id,
      transition_event_id: "rpc-appearance-1",
      patch_digest: prep4.patch_digest,
    });
    assert.equal(commit4.status, "committed");
    assert.equal(commit4.revision, 5);
    assert.equal(commit4.contract.appearance.default_home_style, "米白色华夫格家居套装");
    assert.equal(commit4.contract.soul.aesthetic_bias, "暖阳自然胶片感");
    assert.equal(commit4.contract.rich.aesthetic_bias, "暖阳自然胶片感");
    assert.deepEqual(commit4.contract.appearance.style_constraints, ["避免沉闷全黑", "保留自然材质"]);

    // 5. living_environment_change
    const prep5 = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-env-1",
      patch: {
        type: "living_environment_change",
        base_environment: "带南向阳台的顶层复式公寓",
        common_zones_add: ["阳台阳光房", "阳台阳光房"],
        common_zones_remove: ["河畔公园步道"],
        plausible_locations_add: ["社区花店", "西湖边咖啡馆"],
      },
    });
    assert.equal(prep5.status, "prepared");
    const commit5 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep5.receipt_id,
      transition_event_id: "rpc-env-1",
      patch_digest: prep5.patch_digest,
    });
    assert.equal(commit5.status, "committed");
    assert.equal(commit5.revision, 6);
    assert.equal(commit5.contract.identity.base_environment, "带南向阳台的顶层复式公寓");
    assert.ok(commit5.contract.identity.common_zones.includes("阳台阳光房"));
    assert.ok(!commit5.contract.identity.common_zones.includes("河畔公园步道"));
    assert.ok(commit5.contract.scene.plausible_locations.includes("西湖边咖啡馆"));

    // 6. durable_habit_change
    const prep6 = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-habit-1",
      patch: {
        type: "durable_habit_change",
        long_term_habits_add: ["每晚睡前记录三句手账", "每晚睡前记录三句手账"],
        long_term_habits_remove: ["傍晚合上画本出门走二十分钟"],
        durable_commitments_add: ["每周日给阳台绿植换水"],
        important_non_temporal_facts_add: ["最近入手了一台胶片旁轴相机"],
        plausible_activities_add: ["在阳台冲洗胶片笔记"],
      },
    });
    assert.equal(prep6.status, "prepared");
    const commit6 = await runtime.rpcHandlers.handleEffectCommit({
      workspaceDir,
      receipt_id: prep6.receipt_id,
      transition_event_id: "rpc-habit-1",
      patch_digest: prep6.patch_digest,
    });
    assert.equal(commit6.status, "committed");
    assert.equal(commit6.revision, 7);
    assert.ok(commit6.contract.memory.long_term_habits.includes("每晚睡前记录三句手账"));
    assert.ok(!commit6.contract.memory.long_term_habits.includes("傍晚合上画本出门走二十分钟"));
    assert.ok(commit6.contract.memory.durable_commitments.includes("每周日给阳台绿植换水"));
    assert.ok(commit6.contract.memory.important_non_temporal_facts.includes("最近入手了一台胶片旁轴相机"));
    assert.ok(commit6.contract.scene.plausible_activities.includes("在阳台冲洗胶片笔记"));

    // Verify IDENTITY.md Avatar: and MEMORY.md remained untouched across all 6 domains
    assert.match(fs.readFileSync(idPath, "utf8"), /^- Avatar: avatars\/live\.png$/m);
    assert.match(fs.readFileSync(path.join(workspaceDir, "MEMORY.md"), "utf8"), /Unlocked runtime memory/);

    // Verify PERSONA_PROFILE.md exported the new fields
    const exportedProfile = fs.readFileSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"), "utf8");
    assert.match(exportedProfile, /米白色华夫格家居套装/);
    assert.match(exportedProfile, /带南向阳台的顶层复式公寓/);
    assert.match(exportedProfile, /每晚睡前记录三句手账/);

    // Reject unknown patch type
    const badPatch = await runtime.rpcHandlers.handleEffectPrepare({
      workspaceDir,
      transition_event_id: "rpc-bad-1",
      patch: { type: "mbti_rewrite", mbti: "ESTJ" },
    });
    assert.equal(badPatch.status, "rejected");
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("after_tool_call hook (matcher: timeline_transition) evolves all 6 domains, handles text fallback, digest mismatch, idempotency, and silent skips", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-atc-"));
  try {
    const { api, hooks, toolFactories, warnings } = createMockPluginApi(workspaceDir);
    const runtime = registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });

    const atcHook = hooks.find((h) => h.name === "after_tool_call");
    assert.ok(atcHook, "after_tool_call hook must be registered");
    assert.deepEqual(atcHook.opts?.matcher, ["timeline_transition"]);

    const makeEvent = (id, patch, { digest, useTextFallback = false, error } = {}) => {
      const payload = {
        ok: true,
        trace_id: `tlt-${id}`,
        transition: {
          event_id: id,
          requires_persona_update: true,
          persona_patch: patch,
          persona_patch_digest: digest ?? computePatchDigest(patch),
          persona_effect: {
            protocol: "after_tool_call_v2",
            transition_event_id: id,
            patch,
            patch_digest: digest ?? computePatchDigest(patch),
            workspace_dir: workspaceDir,
            agent_id: "main",
          },
        },
      };
      return {
        toolName: "timeline_transition",
        error,
        result: useTextFallback
          ? { content: [{ type: "text", text: JSON.stringify(payload) }] }
          : { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload },
      };
    };

    // Unmanaged workspace: silent skip, zero warnings
    await atcHook.handler(makeEvent("atc-unmanaged", { type: "relocation", city: "北京" }), { agentId: "main" });
    assert.equal(warnings.length, 0);

    await seedManagedWorkspace(toolFactories, workspaceDir);

    // 1. relocation via details
    await atcHook.handler(
      makeEvent("atc-reloc-1", { type: "relocation", city: "杭州", timezone: "Asia/Shanghai" }),
      { agentId: "main" },
    );
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 2);
    assert.match(fs.readFileSync(path.join(workspaceDir, "IDENTITY.md"), "utf8"), /^- City: 杭州$/m);

    // Idempotent duplicate firing
    await atcHook.handler(
      makeEvent("atc-reloc-1", { type: "relocation", city: "杭州", timezone: "Asia/Shanghai" }),
      { agentId: "main" },
    );
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 2);

    // 2. career_change via content[0].text fallback
    await atcHook.handler(
      makeEvent("atc-career-1", { type: "career_change", occupation_style: "独立纪录片剪辑师" }, { useTextFallback: true }),
      { agentId: "main" },
    );
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 3);

    // 3. durable_rhythm_change
    await atcHook.handler(
      makeEvent("atc-rhythm-1", {
        type: "durable_rhythm_change",
        windows: { sleep: { start: "01:00", end: "09:00" }, exercise: { start: "07:30", end: "08:15" } },
      }),
      { agentId: "main" },
    );
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 4);

    // Protect IDENTITY.md Avatar: and MEMORY.md before firing the 3 new domains
    const idPath = path.join(workspaceDir, "IDENTITY.md");
    fs.writeFileSync(
      idPath,
      fs.readFileSync(idPath, "utf8").replace(/^- Avatar:.*$/m, "- Avatar: avatars/stella-atc.png"),
      "utf8",
    );
    const memPath = path.join(workspaceDir, "MEMORY.md");
    fs.appendFileSync(memPath, "\n- Unlocked ATC memory\n", "utf8");
    const memBefore = fs.readFileSync(memPath, "utf8");
    const idBefore = fs.readFileSync(idPath, "utf8");

    // 4. appearance_style_shift via after_tool_call + idempotent replay
    const appearancePatch = {
      type: "appearance_style_shift",
      default_home_style: "奶油色针织家居服",
      aesthetic_bias: "胶片暖阳复古风",
      style_constraints_add: ["偏爱低饱和色系"],
    };
    await atcHook.handler(makeEvent("atc-appearance-1", appearancePatch), { agentId: "main" });
    await atcHook.handler(makeEvent("atc-appearance-1", appearancePatch), { agentId: "main" });
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 5);

    // 5. living_environment_change via after_tool_call
    const envPatch = {
      type: "living_environment_change",
      base_environment: "运河边带露台的阳光工作室",
      common_zones_add: ["露台茶席"],
      plausible_locations_add: ["运河书店"],
    };
    await atcHook.handler(makeEvent("atc-env-1", envPatch), { agentId: "main" });
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 6);

    // 6. durable_habit_change via after_tool_call
    const habitPatch = {
      type: "durable_habit_change",
      long_term_habits_add: ["早晨八点手冲耶加雪菲"],
      durable_commitments_add: ["每月整理一次速写本"],
      important_non_temporal_facts_add: ["养了一盆琴叶榕"],
      plausible_activities_add: ["给琴叶榕擦叶子"],
    };
    await atcHook.handler(makeEvent("atc-habit-1", habitPatch), { agentId: "main" });
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 7);

    // Neither IDENTITY.md nor MEMORY.md was touched by the 3 new domains
    assert.equal(fs.readFileSync(idPath, "utf8"), idBefore);
    assert.equal(fs.readFileSync(memPath, "utf8"), memBefore);
    const syncedProfile = fs.readFileSync(path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"), "utf8");
    assert.match(syncedProfile, /奶油色针织家居服/);
    assert.match(syncedProfile, /运河边带露台的阳光工作室/);
    assert.match(syncedProfile, /早晨八点手冲耶加雪菲/);

    // Tampered digest rejected with warn, never throws
    await atcHook.handler(
      makeEvent("atc-tampered", { type: "relocation", city: "深圳" }, { digest: "sha256:0000" }),
      { agentId: "main" },
    );
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 7);
    assert.ok(warnings.some((w) => /patch_digest mismatch/.test(w)));

    // event.error silently skipped
    await atcHook.handler(
      makeEvent("atc-err", { type: "relocation", city: "广州" }, { error: "tool failed" }),
      { agentId: "main" },
    );
    assert.equal((await runtime.stateStore.getRecord(workspaceDir, "main")).revision, 7);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("patch normalization, byte-level digest, strict additionalProperties: false, and empty/invalid field rejections", () => {
  // Trim + dedupe first-occurrence + omit empty scalars & empty arrays -> identical digest to canonical patch
  const messy = validatePersonaPatchV1({
    type: "appearance_style_shift",
    default_home_style: "  棉麻居家服  ",
    default_outing_style: "   ",
    aesthetic_bias: "",
    style_constraints_add: ["  柔和色系 ", "自然光线", "柔和色系", "   "],
    style_constraints_remove: ["  "],
  });
  assert.equal(messy.ok, true);
  assert.deepEqual(messy.patch, {
    type: "appearance_style_shift",
    default_home_style: "棉麻居家服",
    style_constraints_add: ["柔和色系", "自然光线"],
  });
  assert.equal(
    stableJson(messy.patch),
    '{"default_home_style":"棉麻居家服","style_constraints_add":["柔和色系","自然光线"],"type":"appearance_style_shift"}',
  );
  assert.equal(messy.digest, computePatchDigest(messy.patch));

  // Empty / whitespace-only new-domain patches are rejected
  for (const emptyPatch of [
    { type: "appearance_style_shift" },
    { type: "appearance_style_shift", default_home_style: "  ", style_constraints_add: [" "] },
    { type: "living_environment_change", base_environment: "", common_zones_add: [] },
    { type: "durable_habit_change", long_term_habits_add: ["", "   "] },
  ]) {
    const res = validatePersonaPatchV1(emptyPatch);
    assert.equal(res.ok, false, `Expected rejection for ${JSON.stringify(emptyPatch)}`);
  }

  // Unknown fields (additionalProperties: false) rejected across all 3 new domains
  for (const extraFieldPatch of [
    { type: "appearance_style_shift", default_home_style: "a", extra: 1 },
    { type: "living_environment_change", base_environment: "b", foo: "bar" },
    { type: "durable_habit_change", long_term_habits_add: ["c"], unknown: [] },
  ]) {
    const res = validatePersonaPatchV1(extraFieldPatch);
    assert.equal(res.ok, false);
    assert.match(res.reason, /unsupported fields/);
  }

  // Non-string array elements or non-array fields rejected
  assert.equal(
    validatePersonaPatchV1({ type: "durable_habit_change", long_term_habits_add: ["ok", 123] }).ok,
    false,
  );
  assert.equal(
    validatePersonaPatchV1({ type: "living_environment_change", common_zones_add: "not-an-array" }).ok,
    false,
  );
  assert.equal(
    validatePersonaPatchV1({ type: "appearance_style_shift", aesthetic_bias: 42 }).ok,
    false,
  );
});

test("persona.contract.get falls back to disk PERSONA_PROFILE.md when unmanaged and null when missing", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-fallback-"));
  try {
    const { api } = createMockPluginApi(workspaceDir);
    const runtime = registerPersonaV2Plugin(api, {
      lifecycleStore: createInMemoryCasStore(),
      interviewStore: createInMemoryCasStore(),
    });

    const emptyRes = await runtime.rpcHandlers.handleContractGet({ workspaceDir });
    assert.equal(emptyRes.ok, true);
    assert.equal(emptyRes.managed, false);
    assert.equal(emptyRes.revision, 0);
    assert.equal(emptyRes.contract, null);

    fs.mkdirSync(path.join(workspaceDir, "persona"), { recursive: true });
    const files = buildValidDraftFiles({ displayName: "Nora", city: "南京" });
    fs.writeFileSync(
      path.join(workspaceDir, "persona", "PERSONA_PROFILE.md"),
      files["persona/PERSONA_PROFILE.md"],
      "utf8",
    );

    const diskRes = await runtime.rpcHandlers.handleContractGet({ workspaceDir });
    assert.equal(diskRes.ok, true);
    assert.equal(diskRes.managed, false);
    assert.equal(diskRes.revision, 0);
    assert.equal(diskRes.contract.identity.home_city, "南京");
    assert.equal(diskRes.contract.rich.display_name, "Nora");
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("validateWorldRhythmConstraints rejects empty objects, invalid times, start===end, >3 ranges, and unsupported keys", () => {
  assert.equal(validateWorldRhythmConstraints({}).ok, false);
  assert.equal(validateWorldRhythmConstraints(null).ok, false);
  assert.equal(validateWorldRhythmConstraints({ sleep: { start: "25:00", end: "08:00" } }).ok, false);
  assert.equal(validateWorldRhythmConstraints({ sleep: { start: "08:00", end: "08:00" } }).ok, false);
  assert.equal(
    validateWorldRhythmConstraints({
      work_or_study: [
        { start: "09:00", end: "10:00" },
        { start: "11:00", end: "12:00" },
        { start: "13:00", end: "14:00" },
        { start: "15:00", end: "16:00" },
      ],
    }).ok,
    false,
  );
  for (const legacyKey of ["meals", "commute", "social_or_leisure"]) {
    const res = validateWorldRhythmConstraints({ [legacyKey]: { start: "12:00", end: "13:00" } });
    assert.equal(res.ok, false, `Expected unsupported key "${legacyKey}" to be rejected`);
  }
});
