import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import test from "node:test";
import { answers, preferences } from "./helpers/candidate.mjs";
import { fixture } from "./helpers/runtime-fixture.mjs";

const require = createRequire(import.meta.url);
const { CREATIVE_KEYS, personalityMaterial, lookupMbtiRecommendation } = require("../dist/src/interview/mbti_lookup.js");
const { answer, initOptions } = require("../dist/src/interview/interview_transitions.js");
const { inspectUser } = require("../dist/src/profile/user_file.js");

test("all 16 selected profiles expose seven role-specific sections without clipping or support modulation", () => {
  const index = require("../assets/mbti/mbti-index.json");
  const types = Object.keys(index.reverse_lookup).filter(key => key !== "_description");
  assert.equal(types.length, 16);
  for (const code of types) {
    assert.ok(lookupMbtiRecommendation(code).recommended);
    const material = personalityMaterial(code);
    assert.equal(CREATIVE_KEYS.length, 7);
    assert.deepEqual(Object.keys(material), CREATIVE_KEYS);
    assert.ok(Object.values(material).every(Boolean));
    assert.doesNotMatch(JSON.stringify(material), /camera_mode|interaction_reference_only|modulation_reference_only|context_mapping/);
    assert.match(material.emotion_patterns, /stress_response/);
    assert.match(material.social_patterns, /repair_style/);
  }
});

test("only exact commands select a city or region. Spaces and disambiguating areas are preserved", () => {
  for (const args of [
    "--city CN/无锡 --global", "--region CA --region CN", "--city US/Hastings", "--city CN/杭州吧",
    "--city CN/未知", "--city London", "--en --en", "--region AA", "--unknown",
  ]) assert.throws(() => initOptions(args.split(" ")), args);
  assert.equal(initOptions("--en --city US/New York --rebuild".split(" ")).requested_city.home_timezone, "America/New_York");
  assert.equal(initOptions(["--city", "US/NE/Hastings"]).requested_city.home_area, "NE");
  assert.equal(initOptions(["--global"]).city_pool, "global");
  assert.equal(initOptions(["--region", "jp"]).city_pool, "JP");
});

test("R01 / R11 owner can return to age from preview without re-entering preferences", async t => {
  const app = fixture(t).boot();
  await app.interview();
  await app.generate();
  const initial = await app.session();
  await app.cmd("back 5");
  assert.equal((await app.session()).step, 5);
  for (const age of [15, 100, 10.5, "20", null]) {
    assert.equal((await app.advance({ action: "set_age", persona_age: age })).ok, false);
    assert.equal((await app.session()).step, 5);
  }
  assert.equal((await app.advance({ action: "set_age", persona_age: 16 })).step, 8);
  const changed = await app.session();
  assert.equal(changed.persona_age, 16);
  assert.ok(changed.generated);
  assert.ok(changed.sample);
  assert.notEqual(changed.draft.id, initial.draft.id);
  assert.deepEqual(changed.user_facts, initial.user_facts);
  assert.equal(app.calls.length, 4);
});

test("correcting an earlier answer resumes the first open question before the draft exists", async t => {
  const app = fixture(t).boot();
  const before = { human_mbti: "INTJ", gender: "Female", partner_mbti: "ISFP", persona_name: "Maya",
    persona_age: 27, preferences: { pacing: "slow" } };
  assert.equal((await app.advance({ action: "start", ...before })).step, 6);
  const corrected = await app.advance({ action: "answer", human_mbti: "ENTJ" });
  assert.equal(corrected.step, 6);
  assert.equal(corrected.field, "expressiveness");
  assert.equal((await app.session()).persona_mbti, "ISFP");
  assert.equal((await app.advance({ action: "answer", preferences })).step, 7);
  assert.equal((await app.advance({ action: "back", question: 2 })).step, 2);
  assert.equal((await app.advance({ action: "set_gender", gender: "Male" })).step, 7);
  const state = await app.session();
  assert.equal(state.persona_name, "Maya");
  assert.equal(state.persona_age, 27);
  assert.equal(state.factsReviewed, undefined);
  assert.deepEqual(state.user_facts, preferences);
  assert.equal(app.calls.length, 0);
});

test("out-of-order preference fragments merge per dimension and a correction replaces only its own value", async t => {
  const app = fixture(t).boot();
  const { pacing, expressiveness, ...last } = preferences;
  assert.equal((await app.advance({ action: "start", preferences: { pacing: "fast", expressiveness } })).step, 1);
  assert.equal((await app.advance({ action: "answer", support_field: "pacing", support_value: pacing })).step, 1);
  const answer = await app.advance({ action: "answer", human_mbti: "INTJ", gender: "Female",
    partner_mbti: "ISFP", persona_name: "Maya", persona_age: 27, preferences: last });
  assert.equal(answer.step, 7);
  assert.deepEqual((await app.session()).user_facts, preferences);
  assert.equal(app.calls.length, 0);
});

test("invalid early preferences cannot strand the interview behind a pending field", async t => {
  const app = fixture(t).boot();
  assert.equal((await app.advance({ action: "start", preferences: { pacing: "slow" } })).step, 1);
  for (const value of [{ preferences: { extra: "fast" } }, { support_field: "pacing", support_value: "invalid" },
    { preferences: { expressiveness: "low" }, support_field: "pacing", support_value: "fast" }]) {
    assert.equal((await app.advance({ action: "answer", ...value })).code, "invalid_answer");
  }
  const state = await app.session();
  assert.deepEqual(state.pendingAnswers.preferences, { pacing: "slow" });
  assert.equal(app.calls.length, 0);
});

test("an explicitly answered last question is retained when the owner clears the final preference", async t => {
  const app = fixture(t).boot();
  const { pacing, ...rest } = preferences;
  const early = await app.advance({ action: "start", human_mbti: "INTJ", gender: "Female",
    partner_mbti: "ISFP", persona_name: "Maya", persona_age: 27, preferences: rest, keep_personal_details: true });
  assert.equal(early.step, 6);
  assert.equal(app.calls.length, 0);
  const shown = await app.advance({ action: "clear", field: "pacing" });
  assert.equal(shown.step, 8);
  assert.equal((await app.session()).user_facts.pacing, null);
  assert.match(shown.sourceReply.text, /Maya/);
  assert.equal(app.calls.length, 2);
  assert.equal(await app.record(), undefined);
});

test("R02 each preference has an explicit answer. No model argument clears omitted fields", async t => {
  const app = fixture(t).boot();
  await app.interview({ steps: answers.slice(0, 5) });
  for (const bad of [{ skip_remaining: true }, { reuse_saved: true }, { support_field: "??", support_value: "low" },
    { preferences: { pacing: "unlisted" } }, { preferences: { ...preferences, extra: "bad" } }]) {
    assert.equal((await app.advance({ action: "set_support_mode", ...bad })).ok, false);
  }
  for (const [support_field, support_value] of Object.entries(preferences)) {
    const status = await app.advance({ action: "set_support_mode", support_field, support_value });
    assert.equal(status.step, support_field === "first_need_when_distressed" ? 7 : 6);
  }
  assert.deepEqual((await app.session()).user_facts, preferences);
  assert.equal((await app.advance({ action: "set_user_facts" })).step, 8);
});

test("R18 / R21 initializing over existing USER data preserves untouched values, explicit clear survives restart and re-review", async t => {
  const { boot, file } = fixture(t);
  const previous = "- Name: Lucy\n- Pronouns: she/her\n- Timezone: Asia/Tokyo\n- Notes: OLD_NOTE\n  - OLD_SECRET\n";
  fs.writeFileSync(file("USER.md"), previous);
  const app = boot();
  await app.interview({ init: "init", steps: [...answers.slice(0, -1), { action: "set_user_facts", call_them: "Lu" }] });
  assert.ok(!JSON.stringify(await app.session()).includes("OLD_SECRET"));
  await app.cmd("clear pronouns");
  const resumed = boot();
  assert.equal((await resumed.session()).user_facts.pronouns, null);
  await resumed.generate();
  const review = await resumed.review();
  assert.doesNotMatch(review.text, /OLD_NOTE|OLD_SECRET/);
  fs.writeFileSync(file("USER.md"), previous.replace("Lucy", "Lucia"));
  assert.equal((await resumed.apply(review)).synchronized, true);
  const actual = fs.readFileSync(file("USER.md"), "utf8");
  assert.ok(actual.endsWith(previous.replace("Lucy", "Lucia").replace(": she/her", ":")));
  assert.equal(inspectUser(actual).fields.call_them, "Lu");
  assert.ok(!JSON.stringify(await resumed.record()).includes("OLD_SECRET"));
});

test("partial compatibility answers keep untouched fields and never imply deletion", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  fs.writeFileSync(file("USER.md"), "- Support reception mode:\n  - pacing: slow\n  - x.vendor: opaque\n  - expressiveness: medium\n");
  await app.interview({ init: "init", steps: answers.slice(0, 5) });
  await app.advance({ action: "set_support_mode", support_field: "pacing", support_value: "fast" });
  await app.cmd("keep-remaining");
  await app.advance({ action: "set_user_facts" });
  await app.generate();
  const review = await app.review();
  assert.ok(review.draft.warnings.includes("partial_preferences"));
  await app.apply(review);
  assert.equal(fs.readFileSync(file("USER.md"), "utf8"), "- Support reception mode:\n  - pacing: fast\n  - x.vendor: opaque\n  - expressiveness: medium\n");
});

test("R22 editing only user data retains locked residence and review, invalidates every former draft", async t => {
  const app = fixture(t).boot();
  await app.interview();
  await app.generate();
  const old = await app.review();
  const state = await app.session();
  await app.cmd("back 6");
  const status = await app.advance({ action: "set_support_mode", support_field: "pacing", support_value: "fast" });
  assert.equal(status.step, 8);
  await app.cmd("back 7");
  await app.advance({ action: "set_user_facts", timezone: "America/New_York", call_them: "阿北" });
  const next = await app.review();
  const edited = await app.session();
  assert.deepEqual(edited.generated, state.generated);
  assert.deepEqual(edited.sample, state.sample);
  assert.notEqual(next.draft.id, old.draft.id);
  assert.equal(app.calls.length, 2);
  assert.equal((await app.apply(old)).code, "show_current_draft");
  assert.equal(await app.record(), undefined);
  assert.equal((await app.apply(next)).revision, 1);
});

test("explicit reuse is private, value-bound and aborts when the reused field changes", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  const name = file("USER.md");
  fs.writeFileSync(name, "- What to call them: Sky\n- Notes: PRIVATE_TOKEN\n");
  await app.interview();
  const reused = await app.cmd("reuse call_them");
  assert.match(reused, /Sky/);
  assert.doesNotMatch(reused, /PRIVATE_TOKEN/);
  fs.writeFileSync(name, "- What to call them: River\n");
  assert.equal((await app.advance({ action: "draft" })).code, "workspace_changed");
  assert.equal(app.calls.length, 2);
  await app.cmd("reuse call_them");
  await app.generate();
  assert.doesNotMatch(JSON.stringify(app.calls), /River|PRIVATE_TOKEN/);
});

test("step 7 rejects malformed scalars, injected control tokens and automatic reuse without consent", async t => {
  const app = fixture(t).boot();
  const current = await app.interview({ steps: answers.slice(0, -1) });
  for (const data of [{ name: "Test<ctrl12>" }, { notes: "<|stop|>" }, { pronouns: "x\n- Name: Y" },
    { notes: "x".repeat(2001) }, { name: "\u2028" }, { timezone: "Invalid/Time" }, { reuse_existing: true }]) {
    assert.throws(() => answer(current, { action: "set_user_facts", ...data }));
  }
  assert.equal(answer(current, { action: "set_user_facts", timezone: "Asia/Shanghai" }).user_facts.timezone, "Asia/Shanghai");
});

test("revising the owner's type preserves a chosen character, selection and paid work", async t => {
  const app = fixture(t).boot();
  await app.interview();
  await app.generate();
  const old = await app.session();
  await app.cmd("back 1");
  const result = await app.advance({ action: "set_human_mbti", human_mbti: "ENFP" });
  assert.equal(result.step, 8);
  const updated = await app.session();
  assert.equal(updated.human_mbti, "ENFP");
  assert.equal(updated.persona_mbti, old.persona_mbti);
  assert.deepEqual(updated.generated, old.generated);
  assert.deepEqual(updated.sample, old.sample);
  assert.equal((await app.apply(await app.review())).revision, 1);
  assert.equal(app.calls.length, 2);
});

test("a clear only answers one preference. Owner can see what will remain without reading notes into the tool", async t => {
  const { boot, file } = fixture(t);
  fs.writeFileSync(file("USER.md"), "- Support reception mode:\n  - pacing: fast\n  - expressiveness: low\n- Notes: HIDDEN_NOTE\n");
  const app = boot();
  await app.interview({ init: "init --en --city CN/Wuxi", steps: answers.slice(0, 5) });
  await app.cmd("clear expressiveness");
  const status = await app.execute("persona_interview_advance", { action: "status" });
  assert.equal(status.step, 6);
  assert.equal(status.field, "pacing");
  assert.doesNotMatch(JSON.stringify(status), /HIDDEN_NOTE|low →/);
  const summary = await app.cmd("preferences");
  assert.match(summary, /expressiveness · low → ∅/);
  assert.match(summary, /pacing · fast \(keep\)/);
  assert.doesNotMatch(summary, /HIDDEN_NOTE/);
  const skip = await app.cmd("keep-remaining");
  assert.match(skip, /personal|name/i);
  await app.advance({ action: "set_user_facts" });
  const shown = await app.generate();
  assert.match(shown.sourceReply.text, /Persona draft/);
  assert.doesNotMatch(shown.sourceReply.text, /Charges may apply/);
  const review = await app.review();
  assert.match(review.text, /pacing · fast \(keep\)/);
  assert.doesNotMatch(review.text, /HIDDEN_NOTE/);
  await app.apply(review);
  const current = fs.readFileSync(file("USER.md"), "utf8");
  assert.doesNotMatch(current, /expressiveness/);
  assert.match(current, /pacing: fast/);
  assert.match(current, /HIDDEN_NOTE/);
});
