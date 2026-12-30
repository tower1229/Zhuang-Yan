import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { completeInterview, withSample, commitInput } from "./helpers/interview.mjs";
import { buildRebuildDraftFiles, buildValidDraftFiles } from "./helpers/persona-draft-fixture.mjs";

const require = createRequire(import.meta.url);
const { reverse_lookup: pairs } = require("../assets/mbti/mbti-index.json");
const { parseSupportReceptionBlock, SUPPORT_MODE_ORDER } = require("../dist/src/contracts/support_reception.js");
const { buildDraftingDirectives, draftingBrief } = require("../dist/src/interview/drafting.js");
const { buildActiveInterviewInjection, detectExplicitInitIntent } = require("../dist/src/interview/interview_prompts.js");
const { resolvePluginRootDir } = require("../dist/src/interview/mbti_lookup.js");

const ALL_16_MBTI = Object.keys(pairs).filter((key) => /^[IE][NS][TF][JP]$/.test(key));

test("P01 every 16-type recommendation and drafting asset comes from the selected type", async (t) => {
  const app = fixture(t).boot();
  assert.equal(ALL_16_MBTI.length, 16);
  for (const human of ALL_16_MBTI) {
    const state = await completeInterview(app.tools, { human, support: "skip" });
    const expected = pairs[human].recommended;
    assert.equal(state.persona_mbti, expected);
    const brief = draftingBrief(state, resolvePluginRootDir());
    const reference = readFileSync(new URL("../references/mbti/" + expected + ".md", import.meta.url), "utf8");
    assert.ok(Object.keys(brief.character).length >= 3);
    for (const excerpt of Object.values(brief.character)) {
      assert.ok(reference.includes(excerpt.split("\n")[0]));
    }
    assert.equal(brief.user.includes("Support reception"), false);
    assert.deepEqual(brief.interaction_guidance, []);
  }
});

test("R01 direct MBTI, age 16-99 bounds, custom ZH/EN name validation, rebuild rejected_names, and Step 3 partner override", async (t) => {
  const { boot, file } = fixture(t);
  writeFileSync(file("IDENTITY.md"), "- Name: PreviousStella\n- Avatar: avatars/keep.png\n", "utf8");
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  // Step 0: confirm_overwrite auto-excludes previous IDENTITY.md Name in rejected_names
  const s0 = await adv({ action: "start", mode: "rebuild" });
  assert.equal(s0.ok, true);
  assert.equal(s0.state.step, 0);
  const confirmed = await adv({ action: "confirm_overwrite", confirmed: true });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.state.step, 1);
  assert.deepEqual(confirmed.state.rejected_names, ["PreviousStella"]);

  // Step 1: direct MBTI validation (valid & invalid)
  for (const badMbti of ["", "INT", "INTJJ", "ABCD", "1234"]) {
    const res = await adv({ action: "set_human_mbti", human_mbti: badMbti });
    assert.equal(res.ok, false, badMbti);
    assert.equal(res.state.step, 1);
  }
  const s1 = await adv({ action: "set_human_mbti", human_mbti: "intj" });
  assert.equal(s1.ok, true);
  assert.equal(s1.state.human_mbti, "INTJ");
  assert.equal(s1.state.persona_mbti, "ENFP");
  assert.equal(s1.state.step, 2);

  // Step 2: gender
  assert.equal((await adv({ action: "set_gender", gender: "Other" })).ok, false);
  const s2 = await adv({ action: "set_gender", gender: "Female" });
  assert.equal(s2.state.step, 3);

  // Step 3: manual set_partner_mbti override clears lookup_result
  assert.equal((await adv({ action: "set_partner_mbti", partner_mbti: "XXXX" })).ok, false);
  const overridden = await adv({ action: "set_partner_mbti", partner_mbti: "entp" });
  assert.equal(overridden.ok, true);
  assert.equal(overridden.state.persona_mbti, "ENTP");
  assert.equal(overridden.state.lookup_result, undefined);
  assert.equal(overridden.state.step, 3);

  // Step 3: refresh rejected_names batch & reject unsafe custom names
  const refreshed = await adv({ action: "set_name", rejected_names: ["Luna", "Nora", "luna"] });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.state.step, 3);
  assert.deepEqual(refreshed.state.rejected_names, ["PreviousStella", "Luna", "Nora"]);

  for (const badName of [
    "",
    "   ",
    "Line1\nLine2",
    "Name\x00Null",
    "<script>alert(1)</script>",
    "# Heading",
    "<!-- comment -->",
    "A".repeat(25),
  ]) {
    const res = await adv({ action: "set_name", persona_name: badName });
    assert.equal(res.ok, false, JSON.stringify(badName));
    assert.equal(res.state.step, 3);
  }

  // Custom Chinese name accepted, then test English name via jump_to_step later
  const zhNamed = await adv({ action: "set_name", persona_name: "林清禾" });
  assert.equal(zhNamed.ok, true);
  assert.equal(zhNamed.state.persona_name, "林清禾");
  assert.equal(zhNamed.state.step, 5);

  // Step 5: direct Age integer (16-99 boundaries & invalid inputs)
  for (const badAge of [15, 100, 0, -5, 25.5, Number.NaN, "27"]) {
    const res = await adv({ action: "set_age", persona_age: badAge });
    assert.equal(res.ok, false, String(badAge));
    assert.equal(res.state.step, 5);
  }
  const minAge = await adv({ action: "set_age", persona_age: 16 });
  assert.equal(minAge.ok, true);
  assert.equal(minAge.state.persona_age, 16);
  assert.equal(minAge.state.step, 6);

  // Skip to Step 8 and jump back to test max boundary 99 and custom English name
  await adv({ action: "set_support_mode", skip_remaining: true });
  await adv({ action: "set_user_facts", user_facts: { pronouns_asked: true } });
  const jumpName = await adv({ action: "confirm_preview", jump_to_step: 3 });
  assert.equal(jumpName.state.step, 3);
  const enNamed = await adv({ action: "set_name", persona_name: "Clara Vance" });
  assert.equal(enNamed.ok, true);
  assert.equal(enNamed.state.persona_name, "Clara Vance");
  assert.equal(enNamed.state.step, 8);
  assert.equal(enNamed.state.return_to_preview, false);
  const jumpAge = await adv({ action: "confirm_preview", jump_to_step: 5 });
  assert.equal(jumpAge.state.step, 5);
  const maxAge = await adv({ action: "set_age", persona_age: 99 });
  assert.equal(maxAge.ok, true);
  assert.equal(maxAge.state.persona_age, 99);
  assert.equal(maxAge.state.step, 8);
  assert.equal(maxAge.state.return_to_preview, false);
});

test("R02 full 5-dimensional support_reception_mode collection and rebuild one-click reuse_saved", async (t) => {
  const { boot, file } = fixture(t);
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  // Full 5-dimensional init collection
  await adv({ action: "start", mode: "init" });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Iris" });
  await adv({ action: "set_age", persona_age: 27 });

  // Invalid field/value rejected; reuse_saved rejected when no saved prefs exist
  assert.equal((await adv({ action: "set_support_mode", reuse_saved: true })).ok, false);
  assert.equal((await adv({ action: "set_support_mode", support_field: "pacing", support_value: "turbo" })).ok, false);

  const chosen5 = {
    expressiveness: "low",
    pacing: "slow",
    closeness_preference: "proactive",
    emotional_intensity_tolerance: "medium",
    first_need_when_distressed: "clarity_first",
  };
  for (let i = 0; i < SUPPORT_MODE_ORDER.length; i++) {
    const field = SUPPORT_MODE_ORDER[i];
    const res = await adv({ action: "set_support_mode", support_field: field, support_value: chosen5[field] });
    assert.equal(res.ok, true);
    assert.equal(res.state.step, i === SUPPORT_MODE_ORDER.length - 1 ? 7 : 6);
  }
  await adv({ action: "set_user_facts", user_facts: { pronouns_asked: true } });
  const ready = await adv({ action: "confirm_preview", confirmed: true });
  assert.deepEqual(ready.state.support_reception_mode, chosen5);

  const initDraft = withSample(buildValidDraftFiles({ closenessPreference: "proactive" }), ready.state);
  const committed = await app.execute("persona_commit_initialization", commitInput(initDraft));
  assert.equal(committed.ok, true, JSON.stringify(committed.errors));
  assert.deepEqual(parseSupportReceptionBlock(readFileSync(file("USER.md"), "utf8")).preferences, chosen5);

  // Rebuild: one-click reuse_saved: true preserves all 5 dimensions
  const kept = await completeInterview(app.tools, { mode: "rebuild", support: "reuse_saved" });
  assert.deepEqual(kept.support_reception_mode, chosen5);

  // Rebuild: skip_remaining clears preferences without reviving PROFILE closeness
  const cleared = await completeInterview(app.tools, { mode: "rebuild", human: "ENTP", name: "Clara", age: 30, support: "skip" });
  assert.deepEqual(cleared.support_reception_mode, {});
  const rebuildDraft = buildRebuildDraftFiles(initDraft);
  const rejected = await app.submit(rebuildDraft, true);
  assert.match(rejected.errors.join(), /closeness_preference conflicts/);
  rebuildDraft["persona/PERSONA_PROFILE.md"] = rebuildDraft["persona/PERSONA_PROFILE.md"].replace(/^- closeness_preference:.*$/m, "");
  const rebuilt = await app.submit(rebuildDraft, true);
  assert.equal(rebuilt.ok, true, JSON.stringify(rebuilt.errors));
  assert.doesNotMatch(readFileSync(file("USER.md"), "utf8"), /Support reception/);
  assert.doesNotMatch(readFileSync(file("persona/PERSONA_PROFILE.md"), "utf8"), /closeness_preference/);
});

test("R02b partial support_reception_mode survives preflight, storage and projection without inventing omitted fields", async (t) => {
  const { boot, file } = fixture(t);
  const app = boot();
  const expected = { first_need_when_distressed: "clarity_first", pacing: "fast" };
  const state = await completeInterview(app.tools, { partner: "ENTP", support: expected });
  assert.deepEqual(state.support_reception_mode, expected);
  assert.equal(state.persona_mbti, "ENTP");
  assert.equal(state.lookup_result, undefined);

  const draft = withSample(buildValidDraftFiles(), state);
  const profile = "persona/PERSONA_PROFILE.md";
  draft[profile] = draft[profile]
    .replace(/^- closeness_preference:.*$/m, "")
    .replace("mbti: ENFP", "mbti: ENTP");
  draft["IDENTITY.md"] = draft["IDENTITY.md"].replace("MBTI: ENFP", "MBTI: ENTP");

  const brief = draftingBrief(state, resolvePluginRootDir());
  draft["USER.md"] = brief.user;
  assert.doesNotMatch(brief.user, /undefined|emotional_intensity_tolerance/);

  const preflight = (user) =>
    app.execute("persona_interview_advance", { action: "preflight", draft: commitInput({ ...draft, "USER.md": user }) });
  assert.equal((await preflight(brief.user + "\n  - emotional_intensity_tolerance: high")).ok, false);
  assert.equal((await preflight(brief.user)).ok, true);

  const committed = await app.execute("persona_commit_initialization", commitInput(draft));
  assert.equal(committed.ok, true, JSON.stringify(committed.errors));
  assert.deepEqual(parseSupportReceptionBlock(readFileSync(file("USER.md"), "utf8")).preferences, expected);
});

test("R11 Step 8 jump_to_step 6 edit-from-preview returns directly to Step 8 and rebuild Step 6 reuse_saved + override advances to Step 7", async (t) => {
  const { boot, workspaceDir } = fixture(t);
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  await adv({ action: "start", mode: "init" });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Iris" });
  await adv({ action: "set_age", persona_age: 27 });

  const initial5 = {
    expressiveness: "low",
    pacing: "slow",
    closeness_preference: "proactive",
    emotional_intensity_tolerance: "medium",
    first_need_when_distressed: "clarity_first",
  };
  for (const field of SUPPORT_MODE_ORDER) {
    const res = await adv({ action: "set_support_mode", support_field: field, support_value: initial5[field] });
    assert.equal(res.ok, true);
  }
  await adv({ action: "set_user_facts", user_facts: { pronouns_asked: true } });

  // Jump from Step 8 to Step 6 -> edit-from-preview mode (must NOT bounce to Step 7)
  const jump6 = await adv({ action: "confirm_preview", jump_to_step: 6 });
  assert.equal(jump6.ok, true);
  assert.equal(jump6.state.step, 6);
  assert.equal(jump6.state.return_to_preview, true);

  const injection = buildActiveInterviewInjection(jump6.state, resolvePluginRootDir(), workspaceDir);
  assert.match(injection, /Edit from Preview/);
  assert.match(injection, /Do NOT advance to Step 7/);
  assert.doesNotMatch(injection, /to advance to Step 7/);

  const edited = await adv({ action: "set_support_mode", support_field: "pacing", support_value: "fast" });
  assert.equal(edited.ok, true);
  assert.equal(edited.state.step, 8);
  assert.equal(edited.state.return_to_preview, false);
  assert.deepEqual(edited.state.support_reception_mode, { ...initial5, pacing: "fast" });

  // Commit so saved 5 preferences exist in USER.md for rebuild
  const confirmed = await adv({ action: "confirm_preview", confirmed: true });
  const initDraft = withSample(buildValidDraftFiles({ closenessPreference: "proactive" }), confirmed.state);
  const committed = await app.execute("persona_commit_initialization", commitInput(initDraft));
  assert.equal(committed.ok, true, JSON.stringify(committed.errors));

  // Rebuild: reach Step 6 and reuse_saved with single-field override
  await adv({ action: "start", mode: "rebuild" });
  await adv({ action: "confirm_overwrite", confirmed: true });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Clara" });
  await adv({ action: "set_age", persona_age: 29 });

  const overridden = await adv({
    action: "set_support_mode",
    reuse_saved: true,
    support_field: "expressiveness",
    support_value: "high",
  });
  assert.equal(overridden.ok, true);
  assert.equal(overridden.state.step, 7);
  assert.deepEqual(overridden.state.support_reception_mode, {
    ...initial5,
    pacing: "fast",
    expressiveness: "high",
  });
});

test("R12 natural language geographic intent parsing and start action wiring", async (t) => {
  // 1. Global random
  const globalIntent = detectExplicitInitIntent("初始化人格，全球随机");
  assert.equal(globalIntent?.cityPool, "global");
  assert.equal(globalIntent?.requestedCityRaw, undefined);
  const appGlobal = fixture(t).boot();
  const startedGlobal = await appGlobal.execute("persona_interview_advance", {
    action: "start",
    mode: "init",
    city_pool: globalIntent.cityPool,
  });
  assert.equal(startedGlobal.ok, true);
  assert.equal(startedGlobal.state.city_pool, "global");

  // 2. Specific city with trailing particle stripped
  const cityIntent = detectExplicitInitIntent("初始化人格，城市选成都吧");
  assert.equal(cityIntent?.requestedCityRaw, "成都");
  assert.equal(cityIntent?.cityPool, undefined);
  const appCity = fixture(t).boot();
  const startedCity = await appCity.execute("persona_interview_advance", {
    action: "start",
    mode: "init",
    requested_city: cityIntent.requestedCityRaw,
  });
  assert.equal(startedCity.ok, true);
  assert.equal(startedCity.state.requested_city?.home_city, "成都");

  // 3. Explicit --region flag
  const regionIntent = detectExplicitInitIntent("初始化人格 --region JP");
  assert.equal(regionIntent?.cityPool, "JP");
  assert.equal(regionIntent?.requestedCityRaw, undefined);
  const appRegion = fixture(t).boot();
  const startedRegion = await appRegion.execute("persona_interview_advance", {
    action: "start",
    mode: "init",
    city_pool: regionIntent.cityPool,
  });
  assert.equal(startedRegion.ok, true);
  assert.equal(startedRegion.state.city_pool, "JP");

  // 4. Conflicting geographic selectors yield neither
  const conflictIntent = detectExplicitInitIntent("初始化人格 --city 成都 --global");
  assert.ok(conflictIntent);
  assert.equal(conflictIntent.cityPool, undefined);
  assert.equal(conflictIntent.requestedCityRaw, undefined);
});

test("R13 age <= 22 end-to-end draftingBrief and buildDraftingDirectives rules", async (t) => {
  const app = fixture(t).boot();
  const state = await completeInterview(app.tools, { age: 20, support: "skip" });
  const brief = draftingBrief(state, resolvePluginRootDir());

  assert.equal(brief.wait, undefined);
  assert.equal(brief.identity_selection.age_band, "campus");
  assert.match(brief.identity_selection.life_stage_rule, /<= 22/);
  assert.equal(brief.sample.age_band, "campus");
  assert.equal(brief.origin_arc_guidance.includes("weaving the locked origin & tension"), false);

  const directives = buildDraftingDirectives(state, brief);
  assert.match(
    directives,
    /Do NOT place origin_paragraph, name_resonance_profile, or execution_trigger_protocol into PERSONA_PROFILE\.md/,
  );
});

test("R18 rebuild Step 7 auto-preserves existing USER.md scalars without reuse_existing and supports explicit clearing", async (t) => {
  const { boot, file } = fixture(t);
  writeFileSync(
    file("USER.md"),
    [
      "- Name: 张三",
      "- What to call them: 老张",
      "- Pronouns:",
      "- Timezone: Asia/Shanghai",
      "- Notes:",
      "  - 后端架构师",
      "",
    ].join("\n"),
    "utf8",
  );
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  await adv({ action: "start", mode: "rebuild" });
  await adv({ action: "confirm_overwrite", confirmed: true });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Iris" });
  await adv({ action: "set_age", persona_age: 28 });
  await adv({ action: "set_support_mode", skip_remaining: true });

  // Submit ONLY pronouns without reuse_existing: true -> Name, What to call them, Timezone preserved
  const s8 = await adv({
    action: "set_user_facts",
    user_facts: { pronouns: "他", notes_asked: true },
  });
  assert.equal(s8.ok, true, JSON.stringify(s8));
  assert.equal(s8.state.step, 8);
  assert.equal(s8.state.user_facts.name, "张三");
  assert.equal(s8.state.user_facts.call_them, "老张");
  assert.equal(s8.state.user_facts.pronouns, "他");
  assert.equal(s8.state.user_facts.timezone, "Asia/Shanghai");

  // Jump back to Step 7 and explicitly clear timezone with ""
  await adv({ action: "confirm_preview", jump_to_step: 7 });
  const cleared = await adv({
    action: "set_user_facts",
    user_facts: { timezone: "" },
  });
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared.state.step, 8);
  assert.equal(cleared.state.user_facts.name, "张三");
  assert.equal(cleared.state.user_facts.call_them, "老张");
  assert.equal(cleared.state.user_facts.timezone, undefined);
});

test("R20 persona_interview_advance start rejects conflicting city_pool and requested_city", async (t) => {
  const app = fixture(t).boot();
  const res = await app.execute("persona_interview_advance", {
    action: "start",
    mode: "init",
    city_pool: "JP",
    requested_city: "CN/成都",
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /city_pool|requested_city/);
});

test("R21 rebuild Step 7 explicit clear persists across Step 8 jump_to_step 7 edit and Step 8 preview displays name", async (t) => {
  const { boot, file, workspaceDir } = fixture(t);
  writeFileSync(
    file("USER.md"),
    [
      "- Name: 张三",
      "- What to call them: 老张",
      "- Pronouns: 他",
      "- Timezone: Asia/Shanghai",
      "- Notes:",
      "  - 后端架构师",
      "",
    ].join("\n"),
    "utf8",
  );
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  await adv({ action: "start", mode: "rebuild" });
  const c0 = await adv({ action: "confirm_overwrite", confirmed: true });
  assert.equal(c0.state.user_facts.existing_seeded, true);
  assert.equal(c0.state.user_facts.name, "张三");
  assert.equal(c0.state.user_facts.timezone, "Asia/Shanghai");

  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Iris" });
  await adv({ action: "set_age", persona_age: 28 });
  await adv({ action: "set_support_mode", skip_remaining: true });

  // Explicitly clear timezone and pronouns on first Step 7 submission
  const s8First = await adv({
    action: "set_user_facts",
    user_facts: { timezone: "", pronouns: "", pronouns_asked: true, notes_asked: true },
  });
  assert.equal(s8First.ok, true, JSON.stringify(s8First));
  assert.equal(s8First.state.step, 8);
  assert.equal(s8First.state.user_facts.timezone, undefined);
  assert.equal(s8First.state.user_facts.pronouns, undefined);

  // Step 8 preview must display name=
  const previewInjection = buildActiveInterviewInjection(s8First.state, resolvePluginRootDir(), workspaceDir);
  assert.match(previewInjection, /name=张三/);

  // Jump back to Step 7: injection must NOT display cleared Timezone/Pronouns from stale disk USER.md
  const back7 = await adv({ action: "confirm_preview", jump_to_step: 7 });
  assert.equal(back7.state.step, 7);
  const step7Injection = buildActiveInterviewInjection(back7.state, resolvePluginRootDir(), workspaceDir);
  assert.match(step7Injection, /Name=张三/);
  assert.match(step7Injection, /What to call them=老张/);
  assert.doesNotMatch(step7Injection, /Timezone=Asia\/Shanghai/);
  assert.doesNotMatch(step7Injection, /Pronouns=他/);

  // Submit ONLY notes on return visit -> cleared timezone and pronouns stay undefined
  const s8Second = await adv({
    action: "set_user_facts",
    user_facts: { notes: "喜欢黑咖啡" },
  });
  assert.equal(s8Second.ok, true, JSON.stringify(s8Second));
  assert.equal(s8Second.state.step, 8);
  assert.equal(s8Second.state.user_facts.name, "张三");
  assert.equal(s8Second.state.user_facts.call_them, "老张");
  assert.equal(s8Second.state.user_facts.notes, "喜欢黑咖啡");
  assert.equal(s8Second.state.user_facts.timezone, undefined);
  assert.equal(s8Second.state.user_facts.pronouns, undefined);
});

test("R22 stale terminal approval clears on Step 8 jump/re-confirm while active pending approval blocks edits", async (t) => {
  const { boot, ctx } = fixture(t);
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  const ready = await completeInterview(app.tools, { age: 26, support: "skip" });
  const approvalId = await app.interviewManager.beginApproval(ctx.sessionKey, ready.interview_id, 60_000);
  assert.ok(approvalId);

  // While approval is actively pending, jump_to_step and confirm_preview are rejected
  const blockedJump = await adv({ action: "confirm_preview", jump_to_step: 5 });
  assert.equal(blockedJump.ok, false);
  assert.match(blockedJump.message, /pending/i);
  const blockedConfirm = await adv({ action: "confirm_preview", confirmed: true });
  assert.equal(blockedConfirm.ok, false);
  assert.match(blockedConfirm.message, /pending/i);

  // Resolve approval as denied -> draftingBrief surfaces terminal approval_note
  await app.interviewManager.resolveApproval(ctx.sessionKey, approvalId, "deny");
  const deniedState = await app.interviewManager.getState(ctx.sessionKey);
  const deniedBrief = draftingBrief(deniedState, resolvePluginRootDir());
  assert.match(deniedBrief.approval_note ?? "", /Last approval: deny/);

  // Jump back to Step 5, update age, and re-confirm preview -> approval clears and drafting directives resume
  const jumped = await adv({ action: "confirm_preview", jump_to_step: 5 });
  assert.equal(jumped.ok, true, JSON.stringify(jumped));
  assert.equal(jumped.state.approval, undefined);
  const aged = await adv({ action: "set_age", persona_age: 29 });
  assert.equal(aged.ok, true);
  assert.equal(aged.state.step, 8);
  const reconfirmed = await adv({ action: "confirm_preview", confirmed: true });
  assert.equal(reconfirmed.ok, true, JSON.stringify(reconfirmed));
  assert.equal(reconfirmed.state.approval, undefined);
  assert.equal(reconfirmed.drafting.approval_note, undefined);
  assert.match(reconfirmed.guidance, /Execute the 5-stage derivation and commit now/);
});

test("R23 buildDraftingDirectives explicitly includes SOUL Core Truths BEGIN/END markers", async (t) => {
  const app = fixture(t).boot();
  const state = await completeInterview(app.tools, { age: 27, support: "skip" });
  const brief = draftingBrief(state, resolvePluginRootDir());
  const directives = buildDraftingDirectives(state, brief);
  assert.match(directives, /<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->/);
  assert.match(directives, /<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->/);
});

test("R24 Step 7 prompt injection does not read unconfirmed USER.md that appears mid-init", async (t) => {
  const { boot, file, workspaceDir } = fixture(t);
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  await adv({ action: "start", mode: "init" });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Iris" });
  await adv({ action: "set_age", persona_age: 27 });
  const s7 = await adv({ action: "set_support_mode", skip_remaining: true });
  assert.equal(s7.state.step, 7);
  assert.deepEqual(s7.state.existing_targets, []);

  // A USER.md appears on disk after init started without overwrite confirmation
  writeFileSync(
    file("USER.md"),
    "- Name: SECRET_UNCONFIRMED_NAME\n- What to call them: SECRET_CALL\n- Timezone: America/New_York\n- Notes:\n  - SECRET_NOTE\n",
    "utf8",
  );

  const injection = buildActiveInterviewInjection(s7.state, resolvePluginRootDir(), workspaceDir);
  assert.doesNotMatch(injection, /SECRET_UNCONFIRMED_NAME|SECRET_CALL|America\/New_York|SECRET_NOTE/);
  assert.match(injection, /No existing USER\.md scalar fields detected/);
});

test("R25 set_user_facts reuse_existing cannot bypass consent gate or resurrect cleared rebuild scalars", async (t) => {
  // Part 1: Fresh init where USER.md appears mid-interview (unconfirmed)
  const fresh = fixture(t);
  const freshApp = fresh.boot();
  const freshAdv = (args) => freshApp.execute("persona_interview_advance", args);

  await freshAdv({ action: "start", mode: "init" });
  await freshAdv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await freshAdv({ action: "set_gender", gender: "Female" });
  await freshAdv({ action: "set_name", persona_name: "Iris" });
  await freshAdv({ action: "set_age", persona_age: 27 });
  await freshAdv({ action: "set_support_mode", skip_remaining: true });

  writeFileSync(
    fresh.file("USER.md"),
    "- Name: SECRET_USER\n- What to call them: SECRET_CALL\n- Pronouns: they/them\n- Timezone: America/New_York\n- Notes:\n  - SECRET_NOTE\n",
    "utf8",
  );
  const unconfirmedRes = await freshAdv({
    action: "set_user_facts",
    user_facts: { reuse_existing: true, pronouns_asked: true },
  });
  assert.equal(unconfirmedRes.ok, true, JSON.stringify(unconfirmedRes));
  assert.equal(unconfirmedRes.state.step, 8);
  assert.equal(unconfirmedRes.state.user_facts.name, undefined);
  assert.equal(unconfirmedRes.state.user_facts.call_them, undefined);
  assert.equal(unconfirmedRes.state.user_facts.pronouns, undefined);
  assert.equal(unconfirmedRes.state.user_facts.timezone, undefined);
  assert.equal(unconfirmedRes.state.user_facts.existing_notes, undefined);

  // Part 2: Confirmed rebuild where timezone was explicitly cleared, then revisited with reuse_existing: true
  const rebuild = fixture(t);
  writeFileSync(
    rebuild.file("USER.md"),
    "- Name: 张三\n- What to call them: 老张\n- Pronouns: 他\n- Timezone: Asia/Shanghai\n",
    "utf8",
  );
  const rebuildApp = rebuild.boot();
  const rebuildAdv = (args) => rebuildApp.execute("persona_interview_advance", args);

  await rebuildAdv({ action: "start", mode: "rebuild" });
  await rebuildAdv({ action: "confirm_overwrite", confirmed: true });
  await rebuildAdv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await rebuildAdv({ action: "set_gender", gender: "Female" });
  await rebuildAdv({ action: "set_name", persona_name: "Iris" });
  await rebuildAdv({ action: "set_age", persona_age: 28 });
  await rebuildAdv({ action: "set_support_mode", skip_remaining: true });

  await rebuildAdv({
    action: "set_user_facts",
    user_facts: { timezone: "", notes_asked: true },
  });
  await rebuildAdv({ action: "confirm_preview", jump_to_step: 7 });
  const revisited = await rebuildAdv({
    action: "set_user_facts",
    user_facts: { reuse_existing: true, notes: "仅更新备注" },
  });
  assert.equal(revisited.ok, true, JSON.stringify(revisited));
  assert.equal(revisited.state.step, 8);
  assert.equal(revisited.state.user_facts.name, "张三");
  assert.equal(revisited.state.user_facts.call_them, "老张");
  assert.equal(revisited.state.user_facts.timezone, undefined);
  assert.equal(revisited.state.user_facts.notes, "仅更新备注");
});

test("R22 Step 6 partial saved_preferences reuse preserves saved dimensions and asks only missing ones", async (t) => {
  const { boot, file, workspaceDir } = fixture(t);
  writeFileSync(
    file("USER.md"),
    [
      "- Name: 小明",
      "- What to call them: 明",
      "- Pronouns: 他",
      "- Timezone: Asia/Shanghai",
      "- Support reception mode:",
      "  - expressiveness: medium",
      "  - closeness_preference: respectful",
    ].join("\n") + "\n",
    "utf8",
  );
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  await adv({ action: "start", mode: "rebuild" });
  await adv({ action: "confirm_overwrite", confirmed: true });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "林清禾" });
  const atStep6 = await adv({ action: "set_age", persona_age: 27 });
  assert.equal(atStep6.ok, true);
  assert.equal(atStep6.state.step, 6);

  const injection = buildActiveInterviewInjection(atStep6.state, resolvePluginRootDir(), workspaceDir);
  assert.match(injection, /2\/5/);
  assert.match(injection, /reuse_saved: true/);
  assert.match(injection, /expressiveness=medium/);
  assert.match(injection, /closeness_preference=respectful/);

  const reused = await adv({ action: "set_support_mode", reuse_saved: true });
  assert.equal(reused.ok, true, JSON.stringify(reused));
  assert.equal(reused.state.step, 6);
  assert.deepEqual(reused.state.support_reception_mode, {
    expressiveness: "medium",
    closeness_preference: "respectful",
  });

  const sPacing = await adv({ action: "set_support_mode", support_field: "pacing", support_value: "medium" });
  assert.equal(sPacing.ok, true);
  assert.equal(sPacing.state.step, 6);
  const sTol = await adv({ action: "set_support_mode", support_field: "emotional_intensity_tolerance", support_value: "high" });
  assert.equal(sTol.ok, true);
  assert.equal(sTol.state.step, 6);
  const sDistress = await adv({ action: "set_support_mode", support_field: "first_need_when_distressed", support_value: "emotion_first" });
  assert.equal(sDistress.ok, true);
  assert.equal(sDistress.state.step, 7);
  assert.deepEqual(reused.state.support_reception_mode, {
    expressiveness: "medium",
    closeness_preference: "respectful",
  });
  assert.deepEqual(sDistress.state.support_reception_mode, {
    expressiveness: "medium",
    closeness_preference: "respectful",
    pacing: "medium",
    emotional_intensity_tolerance: "high",
    first_need_when_distressed: "emotion_first",
  });
});

test("R23 user_facts rejects leaked model control tokens in scalar fields and notes", async (t) => {
  const { boot } = fixture(t);
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  await adv({ action: "start", mode: "init" });
  await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  await adv({ action: "set_gender", gender: "Female" });
  await adv({ action: "set_name", persona_name: "Iris" });
  await adv({ action: "set_age", persona_age: 27 });
  await adv({ action: "set_support_mode", skip_remaining: true });

  const badScalar = await adv({ action: "set_user_facts", user_facts: { name: "Alex<ctrl46>", pronouns_asked: true } });
  assert.equal(badScalar.ok, false);
  assert.match(badScalar.message, /control (?:token|characters)/i);

  const badNotes = await adv({ action: "set_user_facts", user_facts: { notes: "备注<|eot_id|>", pronouns_asked: true } });
  assert.equal(badNotes.ok, false);
  assert.match(badNotes.message, /control (?:token|characters)/i);
});

test("interview_active protocol field reflects explicit active/inactive transitions across interview lifecycle", async (t) => {
  const { boot } = fixture(t);
  const app = boot();
  const adv = (args) => app.execute("persona_interview_advance", args);

  // Not ready preflight -> inactive
  assert.equal((await adv({ action: "preflight", draft: {} })).interview_active, false);

  // Start with invalid city_pool -> inactive
  assert.equal((await adv({ action: "start", mode: "init", city_pool: "ZZ" })).interview_active, false);

  // Active interview steps -> active
  const started = await adv({ action: "start", mode: "init" });
  assert.equal(started.interview_active, true);
  const stepped = await adv({ action: "set_human_mbti", human_mbti: "INTJ" });
  assert.equal(stepped.interview_active, true);

  // Cancel -> inactive
  const cancelled = await adv({ action: "cancel" });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.interview_active, false);

  // Commit without active interview -> inactive
  const premature = await app.execute("persona_commit_initialization", commitInput(buildValidDraftFiles()));
  assert.equal(premature.code, "interview_not_ready");
  assert.equal(premature.interview_active, false);

  // Full interview + preflight + failed commit (stays active) + valid commit (becomes inactive)
  const state = await completeInterview(app.tools);
  const badCommit = await app.execute("persona_commit_initialization", commitInput(buildValidDraftFiles()));
  assert.equal(badCommit.ok, false);
  assert.equal(badCommit.interview_active, true);
  const draft = withSample(buildValidDraftFiles({ closenessPreference: "respectful" }), state);
  const preflight = await adv({ action: "preflight", draft: commitInput(draft) });
  assert.equal(preflight.ok, true, JSON.stringify(preflight));
  assert.equal(preflight.interview_active, true);
  const committed = await app.execute("persona_commit_initialization", commitInput(draft));
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(committed.interview_active, false);
});
