import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import test from "node:test";
import { fixture } from "./helpers/runtime-fixture.mjs";
const require = createRequire(import.meta.url);
const { drawCity, lookupCity } = require("../dist/src/sampling/cities.js");
const { drawSample, nextHistory, resolveAgeBand } = require("../dist/src/sampling/persona_sample.js");
const { catalog } = require("../dist/src/sampling/catalog.js");
const { eligible } = require("../dist/src/sampling/persona_sample.js");
const profile = "persona/PERSONA_PROFILE.md";
const home = lookupCity("CN/深圳市", "zh");
const adult = { user_facts: {},  persona_age: 27, persona_mbti: "ENFP", interview_language: "zh", requested_city: home };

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
  assert.equal(other.occupation, "气象观测");
  assert.deepEqual(other.hobbies, ["记录潮汐", "设计迷宫"]);
  assert.equal(drawSample({ ...adult, persona_age: 16 }).occupation, other.occupation);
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
      assert.ok(sample.ids.hobbies.every(id => !old.ids.hobbies.includes(id)));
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

test("opposite reception preferences leave the same draw unchanged, including linked costs and voice", (t) => {
  const random = t.mock.method(require("node:crypto"), "randomInt", () => 0);
  const gentle = drawSample({ ...adult, user_facts: { ...adult.user_facts,
    expressiveness: "low", pacing: "slow", closeness_preference: "reserved",
    emotional_intensity_tolerance: "low", first_need_when_distressed: "emotion_first",
  } });
  const direct = drawSample({ ...adult, user_facts: { ...adult.user_facts,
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
});

test("age affects creative seeds but neither credentials nor exclusive campus membership", t => {
  const rng = t.mock.method(require("node:crypto"), "randomInt", () => 0);
  for (const [age, band] of [[16, "16-22"], [22, "16-22"], [23, "23-30"], [30, "23-30"],
    [31, "31-45"], [45, "31-45"], [46, "46-99"], [99, "46-99"]]) {
    assert.equal(resolveAgeBand(age), band);
  }
  for (const bad of [15, 100, 17.5, NaN]) assert.throws(() => resolveAgeBand(bad));
  assert.equal(drawSample({ ...adult, persona_age: 20 }).ids.occupation, catalog.school[0][0]);
  rng.mock.mockImplementation(n => n - 1);
  assert.equal(drawSample({ ...adult, persona_age: 20 }).ids.occupation, catalog.work.at(-1)[0]);
  assert.equal(drawSample({ ...adult, occupation: "未收录的自由创作" }).occupation, "未收录的自由创作");
});

test("bilingual catalog covers every pool, six recent hobbies, legacy labels and fallback", () => {
  for (const [key, count] of Object.entries({ work: 40, school: 16, environments: 24, hobbies: 40, origins: 24, aesthetics: 24 })) {
    assert.equal(catalog[key].length, count);
    for (const column of [0, 1, 2]) assert.equal(new Set(catalog[key].map(row => row[column])).size, count);
  }
  for (const domain of ["craft", "analysis", "observation", "performance"]) {
    const entries = catalog.hobbies.filter(row => row[4] === domain);
    assert.equal(entries.length, 10);
    const previous = [[entries[0][0], entries[1][0]], [entries[2][1], entries[3][1]], [entries[4][2], entries[5][2]]];
    assert.deepEqual(eligible(entries, previous), entries.slice(6));
    assert.deepEqual(eligible(entries.slice(0, 6), previous), entries.slice(4, 6));
  }
});

test("sample survives a restart and retries. A new draw is explicit and a failed request does not enter history", async t => {
  const { boot } = fixture(t);
  const failed = boot({ complete: async () => ({ text: "invalid" }) });
  await failed.interview();
  assert.equal((await failed.session()).synthesis.status, "failed");
  const state = await failed.session();
  assert.equal(await failed.record(), undefined);
  failed.dispose();
  const retry = boot();
  await retry.generate();
  assert.deepEqual((await retry.session()).sample, state.sample);
  await retry.cmd("redraw");
  assert.ok((await retry.session()).sample);
  assert.equal(retry.calls.length, 4);
  await retry.generate();
  assert.equal((await retry.session()).sample.home_city, "无锡");
  assert.equal((await retry.submit()).synchronized, true);
  const record = await retry.record();
  assert.equal(record.recent_samples.length, 1);
  assert.ok(!JSON.stringify(record.recent_samples).includes("PRIVATE"));
});

test("existing external fields stay out of creative input, the identity writer and later changes", async t => {
  const { boot, file } = fixture(t);
  const external = "- Appearance: PRIVATE_EXTERNAL\r\n- Avatar: missing.jpg\r\n- Avatar: ???\r\n";
  fs.writeFileSync(file("IDENTITY.md"), external);
  const app = boot();
  const record = await app.initialize({ init: "init --city CN/无锡" });
  assert.ok(fs.readFileSync(file("IDENTITY.md"), "utf8").endsWith(external));
  assert.ok(!JSON.stringify([record, app.calls]).includes("PRIVATE_EXTERNAL"));
});
