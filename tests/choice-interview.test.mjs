import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { completeInterview, withSample, commitInput } from "./helpers/interview.mjs";
import { buildValidDraftFiles } from "./helpers/persona-draft-fixture.mjs";

const require = createRequire(import.meta.url);
const { reverse_lookup: pairs } = require("../assets/mbti/mbti-index.json");
const { types } = require("../references/protocols/choices.json");
const { parseSupportReceptionBlock } = require("../dist/src/contracts/support_reception.js");
const { draftingBrief } = require("../dist/src/interview/drafting.js");
const { resolvePluginRootDir } = require("../dist/src/interview/mbti_lookup.js");

test("P01 every recommendation and drafting asset comes from the selected type", async t => {
  const app = fixture(t).boot();
  assert.equal(new Set(types).size, 16);
  for (const human of types) {
    const state = await completeInterview(app.tools, { human, first: "D" });
    const expected = pairs[human].recommended;
    assert.equal(state.persona_mbti, expected);
    const brief = draftingBrief(state, resolvePluginRootDir());
    const reference = readFileSync(new URL("../references/mbti/" + expected + ".md", import.meta.url), "utf8");
    assert.equal(brief.character.length, 4);
    for (const text of brief.character) assert.ok(reference.includes(text));
    assert.equal(brief.user.includes("Support reception"), false);
    assert.deepEqual(brief.memory_guidance, []);
  }
});

for (const [id, first, follow, expected] of [
  ["P02", "A", "A", { first_need_when_distressed: "emotion_first", closeness_preference: "reserved" }],
  ["P03", "D", null, {}],
  ["P04", "A", "A", { first_need_when_distressed: "emotion_first", closeness_preference: "reserved" }],
  ["P05", "B", "C", { first_need_when_distressed: "clarity_first", pacing: "fast" }],
  ["P06", "C", "A", { first_need_when_distressed: "mixed", expressiveness: "low" }],
  ["P07", "B", "D", { first_need_when_distressed: "clarity_first" }],
]) {
  test(id + " only selected fields survive preflight, storage and projection", async t => {
    const { boot, file } = fixture(t);
    const app = boot();
    const partner = id === "P02" ? "ENTP" : "A";
    const state = await completeInterview(app.tools, { first, follow, partner });
    assert.deepEqual(state.support_reception_mode, expected);
    assert.equal(state.persona_mbti, partner === "A" ? "ENFP" : partner);
    if (partner !== "A") assert.equal(state.lookup_result, undefined);
    const draft = withSample(buildValidDraftFiles(), state);
    const profile = "persona/PERSONA_PROFILE.md";
    draft[profile] = draft[profile].replace(/^- closeness_preference:.*$/m, "").replace("mbti: ENFP", "mbti: " + state.persona_mbti);
    draft["IDENTITY.md"] = draft["IDENTITY.md"].replace("MBTI: ENFP", "MBTI: " + state.persona_mbti);
    const brief = draftingBrief(state, resolvePluginRootDir());
    draft["USER.md"] = brief.user;
    assert.doesNotMatch(brief.user, /undefined|emotional_intensity_tolerance/);
    const preflight = user => app.execute("persona_interview_advance", { action: "preflight", draft: commitInput({ ...draft, "USER.md": user }) });
    const invented = brief.user + (first === "D" ? "\n- Support reception mode:" : "") + "\n  - emotional_intensity_tolerance: high";
    assert.equal((await preflight(invented)).ok, false);
    assert.equal((await preflight(brief.user)).ok, true);
    const committed = await app.execute("persona_commit_initialization", commitInput(draft));
    assert.equal(committed.ok, true, JSON.stringify(committed.errors));
    const user = readFileSync(file("USER.md"), "utf8");
    assert.deepEqual(parseSupportReceptionBlock(user).preferences, expected);
    assert.equal(user.includes("Support reception mode"), first !== "D");
    const stored = readFileSync(file(profile), "utf8");
    assert.ok(stored.includes("mbti: " + state.persona_mbti));
    assert.equal(stored.includes("closeness_preference:"), Boolean(expected.closeness_preference));
  });
}

test("P08 real WebChat choices can change branches, cancel, reject free text and retain the manual partner", async t => {
  const { boot, ctx, file } = fixture(t);
  const app = boot();
  const say = content => app.hooks.get("before_dispatch")({ content, channel: "webchat" }, ctx);
  const active = () => app.interviewManager.getState(ctx.sessionKey);
  const start = await app.command({ ...ctx, args: "init --city 上海" });
  assert.match(start.text, /INTJ/);
  for (const answer of ["INTJ", "A", "B", "Iris", "27", "A", "A"]) await say(answer);
  assert.match((await say("B")).text, /不追问/);
  assert.equal(await app.interviewManager.readyInterview(ctx.sessionKey, (await active()).workspace_key), undefined);
  await say("B");
  assert.match((await say("我想被记住")).text, /还行/);
  assert.deepEqual((await active()).support_reception_mode, {});
  for (const answer of ["B", "C", "B", "C", "ENTP"]) await say(answer);
  assert.deepEqual((await active()).support_reception_mode, { first_need_when_distressed: "clarity_first", pacing: "fast" });
  assert.equal((await active()).persona_mbti, "ENTP");
  assert.match((await say("E")).text, /已取消/);
  assert.equal(await active(), undefined);
  assert.throws(() => readFileSync(file("USER.md")), { code: "ENOENT" });
});

test("A03 existing preferences can be kept or explicitly cleared without reviving PROFILE closeness", async t => {
  const { boot, file } = fixture(t);
  const legacy = buildValidDraftFiles({ closenessPreference: "proactive" });
  writeFileSync(file("USER.md"), legacy["USER.md"]);
  const app = boot();
  const kept = await completeInterview(app.tools, { mode: "rebuild", first: "E" });
  assert.equal(Object.keys(kept.support_reception_mode).length, 5);
  assert.equal(kept.support_reception_mode.closeness_preference, "proactive");
  const reset = await completeInterview(app.tools, { mode: "rebuild", first: "D" });
  assert.deepEqual(reset.support_reception_mode, {});
  const rejected = await app.submit(legacy, true);
  assert.match(rejected.errors.join(), /closeness_preference conflicts/);
  legacy["persona/PERSONA_PROFILE.md"] = legacy["persona/PERSONA_PROFILE.md"].replace(/^- closeness_preference:.*$/m, "");
  const result = await app.submit(legacy, true);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.doesNotMatch(readFileSync(file("USER.md"), "utf8"), /Support reception/);
  assert.doesNotMatch(readFileSync(file("persona/PERSONA_PROFILE.md"), "utf8"), /closeness_preference/);
});

test("A01 one portrait produces five verified files after one approval and preserves the avatar", async t => {
  const { boot, ctx, file } = fixture(t);
  writeFileSync(file("IDENTITY.md"), "- Avatar: assets/approved.jpg\n");
  const app = boot();
  await app.command({ ...ctx, args: "init --city CN/上海" });
  const state = await completeInterview(app.tools, { start: false, mode: "rebuild", first: "A", follow: "A" });
  const toolName = "persona_rebuild_managed_profile";
  const portrait = {
    origin: "我总记得那次" + state.sample.origin + "的经历。因为" + state.sample.tension + "吃过亏。如今动手前总会先确认一遍。",
    home: "家里有一扇朝东的窗，放着一盆常春藤。", work: "赶工时也坚持先把最难的一段试做一遍。",
    habit: "周末会在笔记本记下本周灵感。", place: "窗边的书店", temperament: "说起新点子会加快语速。",
    feeling: "紧张时爱把袖子卷起来。", disagreement: "争执时会拿纸各画一版草图。",
    tradeoff: "我宁愿少接一件活，也想把小时候的爱好继续下去。", decision: "我爱试做小样，有时却误了班车。",
    voice: "刚想到个绝妙的主意，等一下，笔呢？", boundary: "我不愿意随口答应做不到的事。",
    homeOutfit: "浅蓝家居服", outingOutfit: "米白针织衫和牛仔裤", sportsOutfit: "白色运动服",
  };
  const hook = params => app.hooks.get("before_tool_call")({ toolName, params }, ctx);
  for (const invalid of [{ portrait: { ...portrait, user: "injected" } }, { portrait, profile: "other" },
    { portrait: { ...portrait, home: "window\n- home_city: unknown" } }]) {
    assert.equal((await hook(invalid)).block, true);
  }
  const first = await hook({ portrait });
  assert.equal(first.requireApproval?.severity, "critical", first.blockReason);
  await first.requireApproval.onResolution("deny");
  assert.equal(readFileSync(file("IDENTITY.md"), "utf8"), "- Avatar: assets/approved.jpg\n");
  const accepted = await hook({ portrait });
  assert.equal(accepted.requireApproval?.severity, "critical", accepted.blockReason);
  await accepted.requireApproval.onResolution("allow-once");
  const result = await app.execute(toolName, { portrait });
  assert.ok(result.ok, JSON.stringify(result));
  const md = name => readFileSync(file(name + ".md"), "utf8");
  assert.match(md("IDENTITY"), /Avatar: assets\/approved.jpg/);
  assert.match(md("persona/PERSONA_PROFILE"), /home_city_id: CN-310000/);
  assert.ok(md("SOUL").includes(portrait.voice));
  assert.doesNotMatch(md("SOUL") + md("MEMORY"), /emotion_first|reserved/);
  assert.deepEqual(parseSupportReceptionBlock(md("USER")).preferences, state.support_reception_mode);
});
