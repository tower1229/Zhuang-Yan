import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import test from "node:test";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { commitInput, completeInterview, withSample } from "./helpers/interview.mjs";
import { buildValidDraftFiles, buildRebuildDraftFiles } from "./helpers/persona-draft-fixture.mjs";

const require = createRequire(import.meta.url);
const { drawCity, lookupCity } = require("../dist/src/sampling/cities.js");
const { drawSample, nextHistory, resolveAgeBand } = require("../dist/src/sampling/persona_sample.js");
const advance = "persona_interview_advance";
const profile = "persona/PERSONA_PROFILE.md";
const home = lookupCity("CN/深圳市", "zh");
const adult = { persona_age: 27, persona_mbti: "ENFP", interview_language: "zh", requested_city: home };

test("the offline catalog resolves a real tuple, rejects ambiguity and relaxes only exhausted locations", () => {
  const rows = require("../assets/cities.json");
  const mainland = rows.filter(([country]) => country === "CN");
  assert.equal(mainland.length, 31);
  assert.equal(mainland.flatMap((row) => row[4]).length, 694);
  assert.deepEqual(home, { country_code: "CN", city_source: "explicit", home_area: "广东省", home_city: "深圳", home_country: "中国", home_timezone: "Asia/Shanghai" });
  assert.equal(lookupCity("芒市", "zh").home_city, "芒市");
  assert.equal(lookupCity("US/Springfield", "en"), undefined);
  assert.equal(lookupCity("CN/Atlantis", "en"), undefined);
  assert.equal(lookupCity("GB/London", "en").home_timezone, "Europe/London");
  const host = { locale: "zh-CN", timeZone: "Asia/Shanghai" };
  const cities = mainland.flatMap((row) => row[4].map(([city]) => city));
  assert.equal(drawCity(cities.filter((name) => name !== "深圳"), "zh", host).home_city, "深圳");
  const excluded = ["深圳市", ...cities.filter((city) => city !== "深圳" && city !== "北京"), "北京"];
  assert.equal(drawCity(excluded, "zh", host).home_city, "北京");
  assert.equal(drawCity(["Monaco"], "en", { ...host, locale: "en", timeZone: "Europe/Monaco" }).home_city, "Monaco");
  assert.ok(drawCity([], "en", { locale: "en", timeZone: "UTC" }).home_country);
});

test("trait weights influence work, one hobby uses the same skill and one uses a different skill", (t) => {
  const random = t.mock.method(require("node:crypto"), "randomInt", () => 0);
  const sample = drawSample(adult);
  assert.equal(sample.occupation, "钟表维修");
  assert.equal(sample.shared_skill, "craft");
  assert.deepEqual(sample.hobbies, ["篆刻", "魔术"]);
  const tickets = random.mock.calls[0].arguments[0];
  random.mock.resetCalls();
  drawSample({ ...adult, persona_mbti: "ISTJ" });
  assert.ok(random.mock.calls[0].arguments[0] > tickets);
  random.mock.mockImplementation((n) => n - 1);
  const other = drawSample(adult);
  assert.equal(other.occupation, "活动主持");
  assert.deepEqual(other.hobbies, ["街舞", "采集环境音"]);
  assert.equal(drawSample({ ...adult, persona_age: 16 }).occupation, "班级图书角");
});

test("three successful samples roll forward across languages, without retaining names, answers or prose", (t) => {
  t.mock.method(require("node:crypto"), "randomInt", () => 0);
  let record;
  const samples = [];
  for (let i = 0; i < 20; i++) {
    const state = { ...adult, requested_city: undefined, interview_language: i % 2 ? "en" : "zh" };
    const sample = drawSample(state, record);
    if (i === 1) {
      assert.notEqual(sample.occupation, "watch repair");
      assert.ok(!sample.hobbies.includes("seal carving"));
    }
    for (const old of samples.slice(-3)) {
      for (const key of ["home_city", "occupation", "environment", "origin", "tension", "aesthetic"]) {
        assert.notEqual(sample[key], old[key], key);
      }
      assert.ok(sample.hobbies.every((hobby) => !old.hobbies.includes(hobby)));
    }
    const recent_samples = nextHistory(sample, record);
    record = { contract: { identity: { home_city: sample.home_city } }, revision: i + 1, recent_samples };
    assert.equal(recent_samples.length, Math.min(3, i + 1));
    assert.deepEqual(Object.keys(recent_samples[0]).sort(), ["anchors", "city_source", "country_code", "home_area", "home_city", "home_country", "home_timezone"]);
    for (const old of samples.slice(-3)) {
      for (const key of Object.keys(sample.disposition)) assert.notEqual(sample.disposition[key], old.disposition[key]);
    }
    samples.push(sample);
  }
  assert.equal(samples[0].occupation, samples[4].occupation);
});

test("slash override, restart, retry and rebuild use one durable draw per interview", async (t) => {
  const { boot, ctx, workspaceDir, stores } = fixture(t);
  const app = boot();
  const command = (args) => app.command({ ...ctx, args });
  await command("init --city CN/深圳市");
  assert.match((await command("init --city CN/Atlantis")).text, /城市不存在/);
  const state = await completeInterview(app.tools, { start: false });
  assert.equal(state.sample.home_city, "深圳");
  const reloaded = boot();
  const status = await reloaded.execute(advance, { action: "status" });
  assert.deepEqual(status.state.sample, state.sample);
  assert.deepEqual(status.drafting.sample, state.sample);
  assert.equal((await reloaded.execute(advance, { action: "set_user_facts", user_facts: {} })).ok, false);
  assert.equal((await reloaded.submit()).ok, true);
  const record = await reloaded.lifecycleService.getRecord(workspaceDir);
  assert.deepEqual(record.recent_samples, nextHistory(state.sample));
  await command("init --city 深圳");
  const explicit = await completeInterview(app.tools, { start: false, mode: "rebuild" });
  assert.equal(explicit.sample.home_city, "深圳");
  await app.execute(advance, { action: "cancel" });
  const start = await app.execute(advance, { action: "start", requestedCity: home, sampleForDraft: "forged" });
  assert.equal(start.state.requested_city, undefined);
  const options = { mode: "rebuild", human: "ENTP", name: "Clara", age: 30, closeness: "reserved" };
  const second = await completeInterview(app.tools, { ...options, start: false });
  assert.notEqual(second.sample.home_city, "深圳");
  const other = app.factory({ ...ctx, sessionKey: "agent:main:second" });
  await completeInterview(other, options);
  const drafts = buildRebuildDraftFiles(buildValidDraftFiles());
  assert.equal((await app.submit(drafts, true)).ok, true);
  const older = await other.find((tool) => tool.name === advance).execute("check", { action: "preflight", draft: commitInput(drafts) });
  assert.equal(older.details.code, "stale_sample");
  const current = await app.lifecycleService.getRecord(workspaceDir);
  assert.deepEqual(current.recent_samples, nextHistory(second.sample, record));
  const stale = await app.stateStore.rebuildManagedRecord({ workspaceDir, sample: second.sample });
  assert.equal(stale.code, "stale_sample");
  assert.deepEqual(await stores.lifecycleStore.lookup(current.workspace_key), current);
});

test("legacy profiles seed city exclusion, and an older ready interview gets its sample once", async (t) => {
  const { boot, workspaceDir, file, stores, ctx } = fixture(t);
  const app = boot();
  fs.mkdirSync(file("persona"));
  fs.writeFileSync(file(profile), buildValidDraftFiles({ city: "深圳市" })[profile]);
  assert.equal((await app.cmd("adopt")).ok, true);
  const first = await completeInterview(app.tools, { mode: "rebuild" });
  delete first.sample;
  await stores.interviewStore.register("interview:" + ctx.sessionKey, first);
  const upgraded = await app.execute(advance, { action: "status" });
  assert.notEqual(upgraded.state.sample.home_city, "深圳");
  assert.deepEqual((await boot().execute(advance, { action: "status" })).state.sample, upgraded.state.sample);
  assert.equal((await app.lifecycleService.getRecord(workspaceDir)).recent_samples, undefined);
});

test("matching but forged facts, omitted anchors, personal notes and mechanical origins fail before approval", async (t) => {
  const { boot, stores, ctx } = fixture(t);
  const app = boot();
  const state = await completeInterview(app.tools);
  state.user_facts.name = "Lin";
  state.user_facts.notes = "周五晚上去复诊调整牙套";
  await stores.interviewStore.register("interview:" + ctx.sessionKey, state);
  const check = (files) => app.execute(advance, { action: "preflight", draft: commitInput(files) });
  const files = withSample(buildValidDraftFiles(), state);
  const forged = withSample(buildValidDraftFiles(), { sample: { ...state.sample,
    home_city: "Other", home_country: "Elsewhere", home_timezone: "Other/Place",
    occupation: "other", environment: "other", aesthetic: "other", hobbies: ["other", "other"],
    origin: "other", tension: "other",
  } });
  const bad = await check(forged);
  for (const field of ["home_city", "home_country", "home_timezone", "occupation_style", "base_environment",
    "aesthetic_bias", "plausible_activities"]) {
    assert.ok(bad.errors.some((message) => message.includes(field)), field);
  }
  for (const [file, fact] of [[profile, "周五晚上去复诊调整牙套"], ["SOUL.md", "我每晚陪 Lin 聊天。"]]) {
    const result = await check({ ...files, [file]: files[file] + "\n" + fact });
    assert.match(result.errors.join(), /personal notes/);
    assert.ok(!result.errors.join().includes(fact));
  }
  const wrongVersion = { ...files, [profile]: files[profile].replace("schema_version: 1.0", "schema_version: 2.0") };
  assert.match((await check(wrongVersion)).errors.join(), /schema_version/);
  assert.equal((await check(files)).ok, true);
  assert.deepEqual(await stores.lifecycleStore.entries(), []);
});

test("opposite reception preferences leave the same draw unchanged, including linked costs and voice", (t) => {
  const random = t.mock.method(require("node:crypto"), "randomInt", () => 0);
  const gentle = drawSample({ ...adult, support_reception_mode: {
    expressiveness: "low", pacing: "slow", closeness_preference: "reserved",
    emotional_intensity_tolerance: "low", first_need_when_distressed: "emotion_first",
  } });
  const direct = drawSample({ ...adult, support_reception_mode: {
    expressiveness: "high", pacing: "fast", closeness_preference: "proactive",
    emotional_intensity_tolerance: "high", first_need_when_distressed: "clarity_first",
  } });
  assert.deepEqual(gentle, direct);
  assert.equal(direct.disposition.drive, "探索未知");
  assert.equal(direct.disposition.tradeoff, "自由与承诺");
  assert.equal(direct.disposition.decision, "先试一小步");
  assert.equal(direct.tension, "临时改主意");
  assert.equal(direct.disposition.humor, "冷幽默");
  assert.equal(direct.disposition.cadence, "短句");
  random.mock.mockImplementation((n) => n - 1);
  const alternate = drawSample(adult);
  assert.equal(alternate.disposition.drive, "保护弱者");
  assert.equal(alternate.disposition.decision, "换位想象");
  assert.equal(alternate.tension, "想得太远");
});

test("confirmed timezone wins over conflicting host, explicit region and disambiguated city take priority", async (t) => {
  const host = { locale: "en-US", timeZone: "America/Chicago" };
  const zone = "Asia/Shanghai (GMT+8)";
  const local = drawCity(["深圳"], "zh", host, zone);
  assert.equal(local.city_source, "user_timezone");
  assert.equal(local.country_code, "CN");
  assert.notEqual(local.home_city, "深圳");
  assert.equal(drawCity([], "zh", host, zone, "global").city_source, "global");
  assert.equal(drawCity([], "zh", host, zone, "JP").country_code, "JP");
  assert.equal(drawCity([], "zh", host, "invalid").city_source, "host_timezone");
  assert.equal(lookupCity("US/Hastings", "zh"), undefined);
  for (const area of ["MN", "NE"]) assert.equal(lookupCity("US/" + area + "/Hastings", "zh").home_area, area);
  const { boot, ctx } = fixture(t);
  const app = boot();
  const cmd = (args) => app.command({ ...ctx, args });
  await cmd("init --region JP");
  assert.match((await cmd("init --global --region US")).text, /单选/);
  assert.match((await cmd("init --region ZZ")).text, /单选/);
  assert.equal((await completeInterview(app.tools, { start: false })).sample.country_code, "JP");
  await cmd("init --global");
  assert.equal((await completeInterview(app.tools, { start: false })).sample.city_source, "global");
  await cmd("init --city US/NE/Hastings");
  const state = await completeInterview(app.tools, { start: false });
  const draft = withSample(buildValidDraftFiles(), state);
  const check = (files) => app.execute(advance, { action: "preflight", draft: commitInput(files) });
  assert.equal((await check(draft)).ok, true);
  const wrong = { ...draft, [profile]: draft[profile].replace("US/NE", "US/MN") };
  assert.match((await check(wrong)).errors.join(), /base_environment/);
});

test("R08 age-aware sampling draws campus anchors for age <= 22, work anchors for age >= 23, and stays compatible with legacy recent_samples", (t) => {
  assert.equal(resolveAgeBand(16), "campus");
  assert.equal(resolveAgeBand(22), "campus");
  assert.equal(resolveAgeBand(23), "early_career");
  assert.equal(resolveAgeBand(30), "early_career");
  assert.equal(resolveAgeBand(31), "mid_career");
  assert.equal(resolveAgeBand(45), "mid_career");
  assert.equal(resolveAgeBand(46), "senior");
  assert.equal(resolveAgeBand(undefined), "early_career");

  const schoolZh = new Set(["校刊", "校队", "校园广播", "科学社", "手工社", "班级图书角"]);
  const workZh = new Set([
    "钟表维修", "木工", "服装制版", "印刷校色", "园艺", "建筑测绘",
    "图书编目", "食品检测", "物流调度", "舞台灯光", "录音剪辑", "活动主持",
  ]);

  for (const age of [16, 19, 22]) {
    const sample = drawSample({ ...adult, persona_age: age });
    assert.equal(sample.age_band, "campus");
    assert.ok(schoolZh.has(sample.occupation), `age ${age} drew ${sample.occupation}`);
  }
  for (const age of [23, 28, 38, 52]) {
    const sample = drawSample({ ...adult, persona_age: age });
    assert.notEqual(sample.age_band, "campus");
    assert.ok(workZh.has(sample.occupation), `age ${age} drew ${sample.occupation}`);
  }

  // Backward compatibility with legacy recent_samples lacking age_band / disposition
  const legacyRecord = {
    revision: 2,
    contract: { identity: { home_city: "深圳" } },
    recent_samples: [{ home_city: "深圳", anchors: { occupation: "钟表维修", hobbies: ["篆刻"] } }],
  };
  const next = drawSample({ ...adult, requested_city: undefined, persona_age: 27 }, legacyRecord);
  assert.equal(next.age_band, "early_career");
  assert.notEqual(next.home_city, "深圳");
  assert.notEqual(next.occupation, "钟表维修");
});

test("external appearance is preserved and flagged on rebuild without exposing its content", async (t) => {
  const { boot, file, ctx } = fixture(t);
  fs.writeFileSync(file("IDENTITY.md"), "- **Appearance:** private detail\n");
  const app = boot();
  const state = await completeInterview(app.tools, { mode: "rebuild" });
  const draft = withSample(buildValidDraftFiles(), state);
  const res = await app.execute(advance, { action: "preflight", draft: commitInput(draft) });
  assert.match(res.warnings.join(), /外观/);
  assert.doesNotMatch(res.warnings.join(), /private detail/);
  const result = await app.submit(buildValidDraftFiles(), true);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.warnings.join(), /外观/);
  const context = await app.hooks.get("before_prompt_build")({ prompt: "你好" }, { workspaceDir: ctx.workspaceDir, agentId: "main" });
  assert.match(context.prependSystemContext, /Never treat historical permission/);
  assert.notEqual((await app.cmd("status")).last_draw.source, "user_timezone", "skipped profile has no user timezone");
  assert.match(fs.readFileSync(file("IDENTITY.md"), "utf8"), /private detail/);
});
