import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { extractIdentityFields } from "../dist/src/profile/identity_card.js";

const changes = [
  { type: "relocation", city: "杭州", timezone: "Asia/Shanghai" },
  { type: "career_change", occupation_style: "独立视觉策展人" },
  { type: "durable_rhythm_change", windows: {
    sleep: { start: "01:00", end: "09:00" }, work_or_study: [{ start: "10:00", end: "18:00" }],
    exercise: { start: "18:30", end: "19:30" }, errands: { start: "16:00", end: "17:00" },
  } },
  { type: "appearance_style_shift", default_home_style: "  米白色华夫格家居套装  ",
    default_outing_style: "浅杏色风衣配直筒牛仔裤", default_exercise_style: "燕麦色针织运动背心",
    aesthetic_bias: "暖阳自然胶片感", style_constraints_add: [" 避免沉闷全黑 ", "避免沉闷全黑", "保留自然材质"] },
  { type: "living_environment_change", base_environment: "带南向阳台的顶层复式公寓",
    common_zones_add: ["阳台阳光房", "阳台阳光房"], plausible_locations_add: ["社区花店", "西湖边咖啡馆"] },
  { type: "durable_habit_change", long_term_habits_add: ["每晚睡前记录三句手账", "每晚睡前记录三句手账"],
    durable_commitments_add: ["每周日给阳台绿植换水"], important_non_temporal_facts_add: ["最近入手了一台胶片旁轴相机"],
    plausible_activities_add: ["在阳台冲洗胶片笔记"] },
];
const proposal = (patch, revision = 1, id = patch.type) =>
  ({ transition_event_id: id, expected_revision: revision, patch });

async function rpc(app, name, params, valid = true) {
  let output;
  await app.rpc.get("persona." + name)({
    params: { agentId: "main", ...params },
    respond(ok, result, error) {
      output = { ok, result, error };
    },
  });
  assert.equal(output.ok, valid, JSON.stringify(output));
  return valid ? output.result : output.error;
}

test("direct changes commit once across all six domains without a producer or an approval hook", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  await app.initialize();
  const read = name => fs.readFileSync(file(name), "utf8");
  const other = ["USER.md", "SOUL.md", "MEMORY.md"];
  fs.writeFileSync(file("MEMORY.md"), "EXTERNAL_MEMORY");
  fs.appendFileSync(file("IDENTITY.md"), "\n- Avatar: EXTERNAL_AVATAR\n");
  const before = other.map(read);
  assert.equal(app.hooks.has("after_tool_call"), false);
  assert.deepEqual((await rpc(app, "contract.get")).capabilities.allowed_change_types, changes.map(c => c.type));
  for (const [i, patch] of changes.entries()) {
    const revision = i + 1;
    const input = proposal(patch, revision);
    const card = read("IDENTITY.md");
    assert.equal((await rpc(app, "effect.prepare", input)).status, "retired");
    assert.equal((await rpc(app, "effect.commit", input)).status, "retired");
    assert.equal((await app.record()).revision, revision);
    const request = { expected_revision: revision, patch };
    const applied = await app.execute("persona_apply_change", request);
    assert.equal(applied.synchronized, true, JSON.stringify(applied));
    assert.equal(applied.revision, revision + 1);
    assert.equal((await app.execute("persona_apply_change", request)).idempotent, true);
    const current = await app.record();
    assert.equal(current.revision, revision + 1);
    assert.ok(current.last_evolutions[patch.type].patch_digest);
    assert.deepEqual(other.map(read), before);
    assert.match(read("IDENTITY.md"), /EXTERNAL_AVATAR/);
    if (i) assert.equal(read("IDENTITY.md"), card);
    else {
      assert.equal(extractIdentityFields(read("IDENTITY.md")).city, "杭州");
      assert.notEqual(current.contract.identity.home_city_id, current.contract.identity.base_environment_city_id);
    }
  }
  const { contract } = await app.record();
  assert.equal(contract.identity.home_city_id, contract.identity.base_environment_city_id);
  assert.equal(contract.identity.occupation_style, "独立视觉策展人");
  assert.equal(contract.appearance.default_home_style, "米白色华夫格家居套装");
  assert.equal(contract.memory.long_term_habits.filter(v => v === "每晚睡前记录三句手账").length, 1);
  assert.equal(app.calls.length, 2);
});

test("old proposals, receipts and stale writes cannot take effect", async t => {
  const { boot } = fixture(t);
  const app = boot();
  const saved = await app.initialize();
  for (const payload of [proposal(changes[1]), { draft_id: "old" }, { confirmed: true }, { patch: changes[0] }]) {
    assert.equal((await app.execute("persona_apply_change", payload)).ok, false);
  }
  assert.equal(app.tools.some(t => t.name === "persona_propose_change"), false);
  assert.deepEqual(await app.record(), saved);
  const update = { expected_revision: 1, patch: changes[1] };
  assert.equal((await app.execute("persona_apply_change", update)).revision, 2);
  app.dispose();
  const restarted = boot();
  assert.equal((await restarted.execute("persona_apply_change", update)).idempotent, true);
  assert.equal((await restarted.execute("persona_apply_change", { ...update, patch: changes[3] })).status, "stale_revision");
  assert.equal((await restarted.execute("persona_apply_change", { ...update, expected_revision: 2 })).status, "unchanged");
  assert.equal((await restarted.record()).revision, 2);
});

test("concurrent changes for the same observed revision cannot silently rebase", async t => {
  const { boot } = fixture(t);
  const first = boot();
  await first.initialize();
  const second = boot({ context: { sessionId: "alternate" } });
  const results = await Promise.all([first, second].map((app, i) =>
    app.execute("persona_apply_change", { expected_revision: 1, patch: changes[i ? 1 : 3] })));
  assert.equal(results.filter(r => r.committed).length, 1);
  assert.equal(results.filter(r => r.status === "stale_revision").length, 1);
  assert.equal((await first.record()).revision, 2);
  assert.equal((await second.record()).revision, 2);
});

test("RPC stays scoped and exposes capabilities and revision without reading or exporting private files", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  fs.mkdirSync(file("persona"));
  fs.writeFileSync(file("persona/PERSONA_PROFILE.md"), "PRIVATE_METADATA");
  const status = await rpc(app, "contract.get");
  assert.equal(status.managed, false);
  assert.equal(status.revision, 0);
  assert.equal(status.contract, undefined);
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE_METADATA/);
  assert.equal((await rpc(app, "effect.prepare", proposal(changes[0]))).status, "retired");
  for (const input of [{ agentId: "" }, { agentId: undefined }, { workspaceDir: file("persona") }]) {
    assert.equal((await rpc(app, "contract.get", input, false)).code, "INVALID_REQUEST");
  }
  assert.equal((await rpc(app, "effect.commit", { receipt_id: "forged" })).status, "retired");
  assert.equal(app.calls.length, 0);
});

test("the direct change tool advertises only durable contract fields, no cross-plugin activity", t => {
  const app = fixture(t).boot();
  const schema = app.tools.find(t => t.name === "persona_apply_change").parameters.properties.patch;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["type"]);
  for (const change of changes) {
    assert.ok(schema.properties.type.enum.includes(change.type));
    for (const key of Object.keys(change)) assert.ok(schema.properties[key], key);
  }
  assert.equal(schema.properties.action, undefined);
});

test("the private prompt follows the current contract across moves, returns, removals and partial edits", async t => {
  const { boot, ctx } = fixture(t);
  const app = boot();
  await app.initialize();
  const prompt = async () => {
    const view = await app.hooks.get("before_prompt_build")({}, {
      ...ctx, runId: crypto.randomUUID(), trigger: "user",
      memoryAudience: { kind: "owner-private", agentId: "main" }, assertMemoryAudienceCurrent() {},
    });
    assert.doesNotMatch(view.prependSystemContext, /Current confirmed profile details|南向阳台|北窗小院/);
    return view.prependContext ?? "";
  };
  async function change(patch) {
    const rev = (await app.record()).revision;
    const result = await app.execute("persona_apply_change", { expected_revision: rev, patch });
    assert.equal(result.synchronized, true, JSON.stringify(result));
  }
  await change({ type: "living_environment_change", base_environment: "南向阳台", common_zones_add: ["无锡旧居花园"] });
  assert.match(await prompt(), /南向阳台/);
  await change(changes[0]);
  assert.match(await prompt(), /杭州/);
  assert.doesNotMatch(await prompt(), /南向阳台|无锡旧居花园/);
  await change({ type: "relocation", city: "无锡" });
  assert.match(await prompt(), /南向阳台/);
  await change(changes[0]);
  await change({ type: "living_environment_change", base_environment: "北窗小院" });
  assert.match(await prompt(), /北窗小院/);
  assert.doesNotMatch(await prompt(), /南向阳台|无锡旧居花园/);

  await change({ type: "appearance_style_shift", default_home_style: "卡其色亚麻衫" });
  await change({ type: "appearance_style_shift", default_outing_style: "深蓝短风衣" });
  await change({ type: "durable_habit_change", long_term_habits_add: ["养水仙", "手写书签"] });
  await change({ type: "durable_habit_change", long_term_habits_remove: ["养水仙"] });
  const view = await prompt();
  for (const fact of ["北窗小院", "卡其色亚麻衫", "深蓝短风衣", "手写书签"]) assert.ok(view.includes(fact), fact);
  assert.doesNotMatch(view, /养水仙|_add|_remove|transition_event_id/);

  const longHabits = ["A", "B", "C", "D"].map(ch => ch.repeat(1024));
  await change({ type: "durable_habit_change", long_term_habits_add: longHabits });
  const limited = await prompt();
  assert.ok(limited.includes(longHabits.at(-1)), "keep the newest complete item when the full array exceeds budget");
  assert.ok(limited.includes("北窗小院"), "retain the current location");
  assert.doesNotMatch(limited, /南向阳台/);
});

test("manual PROFILE conflicts suppress only unverified facts, independent USER preferences remain live", async t => {
  const { boot, file, ctx } = fixture(t);
  const app = boot();
  await app.initialize();
  const profile = file("persona/PERSONA_PROFILE.md");
  const prompt = async () => (await app.hooks.get("before_prompt_build")({}, {
    ...ctx, runId: crypto.randomUUID(), trigger: "user", memoryAudience: { kind: "owner-private", agentId: "main" },
    assertMemoryAudienceCurrent() {},
  })).prependContext;
  const career = "CURRENT_CAREER";
  const change = async (revision, patch) => app.execute("persona_apply_change", { expected_revision: revision, patch });
  assert.equal((await change(1, { type: "career_change", occupation_style: career })).revision, 2);
  assert.equal((await change(2, { type: "appearance_style_shift", default_home_style: "CURRENT_HOME_STYLE" })).revision, 3);
  const original = fs.readFileSync(profile, "utf8");
  assert.match(await prompt(), /CURRENT_CAREER/);
  fs.writeFileSync(profile, original + "\n<!-- Local note -->\n");
  assert.match(await prompt(), /CURRENT_CAREER/);
  const edited = original.replaceAll(career, "MANUAL_CAREER");
  fs.writeFileSync(profile, edited);
  const text = await prompt();
  assert.doesNotMatch(text, /CURRENT_CAREER/);
  assert.match(text, /CURRENT_HOME_STYLE/);
  assert.match(text, /PERSONA_INTERACTION_V1/);
  assert.equal(fs.readFileSync(profile, "utf8"), edited);
  assert.equal((await change(3, { type: "career_change", occupation_style: "OVERWRITE" })).code, "workspace_changed");
  assert.equal(fs.readFileSync(profile, "utf8"), edited);
  for (const bytes of ["malformed", new Uint8Array([255]), undefined]) {
    if (bytes) fs.writeFileSync(profile, bytes);
    else fs.unlinkSync(profile);
    const current = await prompt();
    assert.doesNotMatch(current, /CURRENT_/);
    assert.match(current, /PERSONA_INTERACTION_V1/);
  }
});

test("status can compare a specific proposal without creating a transaction or publishing any change", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  await app.initialize();
  const current = await app.record();
  const profile = file("persona/PERSONA_PROFILE.md");
  const initial = fs.readFileSync(profile);
  const count = app.calls.length;
  for (const patch of changes) {
    const result = await app.execute("persona_lifecycle_status", { patch });
    assert.equal(result.revision, 1);
    assert.ok(result.changes.length > 0);
    assert.equal(result.targets.includes("IDENTITY.md"), patch.type === "relocation");
    assert.ok(!JSON.stringify(result).includes("PRIVATE_"));
    assert.deepEqual(await app.record(), current);
    assert.equal(await app.session(), undefined);
  }
  assert.equal(app.calls.length, count);
  assert.deepEqual(fs.readFileSync(profile), initial);
  const patch = { type: "career_change", occupation_style: current.contract.identity.occupation_style };
  assert.deepEqual((await app.execute("persona_lifecycle_status", { patch })).changes, []);
  assert.equal((await app.execute("persona_lifecycle_status", { patch, expected_revision: 1 })).ok, false);
});
