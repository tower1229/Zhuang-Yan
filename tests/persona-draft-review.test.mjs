import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { answers, candidate, preferences } from "./helpers/candidate.mjs";

const advance = "persona_interview_advance";
const commit = "persona_commit_initialization";
const details = { human_mbti: "INTJ", gender: "Female", partner_mbti: "ISFP", persona_name: "Maya",
  persona_age: 27, preferences, name: "PRIVATE_USER", notes: "PRIVATE_NOTE" };

test("automatic draft is visible before a later owner turn can adopt it", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  assert.equal(app.hooks.has("before_tool_call"), false);
  assert.equal(app.tools.length, 6);
  const result = await app.execute(advance, { action: "start", city: "CN/Wuxi", ...details });
  const shown = result.sourceReply.text;
  for (const item of ["Maya", "ISFP", "27", candidate().occupation, candidate().voice.gentle_disagreement, "SOUL.md"]) {
    assert.ok(shown.includes(item), item);
  }
  assert.doesNotMatch(shown, /approve|draft_id|synthesis_id|generate [a-f0-9]{24}/);
  assert.equal(app.calls.length, 2);
  for (const request of app.calls) assert.doesNotMatch(JSON.stringify(request.messages), /PRIVATE_|INTJ|respectful/);
  assert.equal((await app.execute(commit, {})).committed, undefined);
  assert.equal((await app.execute(commit, { approved: true })).committed, undefined);
  assert.equal(await app.record(), undefined);
  assert.equal(fs.existsSync(file("SOUL.md")), false);
  assert.equal((await app.execute(commit, {}, { context: { runId: "retry" } })).committed, undefined);
  const done = await app.adopt(shown);
  assert.equal(done.synchronized, true, JSON.stringify(done));
  assert.equal(done.revision, 1);
  assert.equal(app.calls.length, 2);
  assert.ok(fs.readFileSync(file("SOUL.md"), "utf8").includes(candidate().voice.gentle_disagreement));
  assert.equal((await app.record()).revision, 1);
});

for (const [init, clue, cue] of [
  ["init --city CN/Wuxi", "愿意等漆干。", "有不同意见"],
  ["init --en --city CN/Wuxi", "I can wait.", "Gentle disagreement"],
]) {
  test(`preserve complete sentences and identify the speaker's lines in ${init}`, async t => {
    const { boot, file } = fixture(t);
    const content = candidate();
    content.vibe = clue;
    content.space.layout = clue;
    content.truths[0] = clue;
    content.voice.gentle_disagreement = clue;
    const app = boot({ complete: p => ({ text: JSON.stringify(p.useUtilityModel ? { pass: true, issues: [] } : content) }) });
    await app.interview({ init });
    const item = await app.review();
    assert.ok(!item.shown.includes(clue + ",") && !item.shown.includes(clue + "，"));
    const line = "- " + cue + " · " + clue;
    assert.ok(item.shown.split("\n").includes(line));
    assert.ok(item.shown.indexOf("IDENTITY.md") < item.shown.indexOf("persona/PERSONA_PROFILE.md"));
    assert.equal((await app.apply(item)).revision, 1);
    assert.ok(fs.readFileSync(file("SOUL.md"), "utf8").split("\n").includes(line));
  });
}

test("role answers cannot replace the owner's type or mark optional facts answered", async t => {
  const app = fixture(t).boot();
  const { human_mbti, name, notes, ...role } = details;
  const start = await app.execute(advance, { action: "start", ...role });
  assert.equal(start.step, 1);
  const forged = await app.execute(advance, { action: "answer", step: 8, compatibilitySkip: true, factsReviewed: true });
  assert.equal(forged.ok, false);
  assert.equal((await app.execute(advance, { action: "answer", human_mbti })).step, 7);
  assert.equal(app.calls.length, 0);
  const result = await app.execute(advance, { action: "set_user_facts" });
  assert.ok(result.sourceReply.text.includes("Maya"));
  assert.equal((await app.session()).human_mbti, "INTJ");
  assert.equal(await app.record(), undefined);
});

test("empty optional fields never stand in for the owner's decision about personal details", async t => {
  const { boot, file } = fixture(t);
  fs.writeFileSync(file("USER.md"), "- Name: Alice\n- Notes: PRIVATE_PRIOR\n");
  const app = boot();
  const first = await app.execute(advance, { action: "start", language: "en", ...details,
    name: "", notes: "", call_them: "", pronouns: "", timezone: "", city: "CN/Wuxi" });
  assert.equal(first.step, 7, JSON.stringify(first));
  assert.equal(app.calls.length, 0);
  const draft = await app.advance({ action: "answer", keep_personal_details: true, notes: "" });
  assert.match(draft.sourceReply.text, /Persona draft/);
  assert.equal((await app.adopt(draft.sourceReply.text)).revision, 1);
  assert.ok(fs.readFileSync(file("USER.md"), "utf8").includes("PRIVATE_PRIOR"));
  assert.equal(app.calls.length, 2);
});

test("individual answers accept the interview language without skipping steps or repeating a draft", async t => {
  const app = fixture(t).boot();
  const { name, notes, human_mbti, ...choices } = details;
  const first = await app.advance({ action: "start", ...choices, language: "zh", city: "CN/Wuxi" });
  assert.equal(first.step, 1);
  const answer = await app.execute(advance, { action: "set_human_mbti", human_mbti, language: "en" });
  assert.equal(answer.step, 7, JSON.stringify(answer));
  assert.equal((await app.session()).interview_language, "en");
  const replay = await app.execute(advance, { action: "set_human_mbti", human_mbti });
  assert.equal(replay.step, 7, JSON.stringify(replay));
  assert.equal(app.calls.length, 0);
  const last = { action: "set_user_facts", language: "en" };
  const result = await app.execute(advance, last);
  assert.match(result.sourceReply.text, /Persona draft/);
  const repeated = await app.execute(advance, { action: "set_user_facts" });
  assert.equal(repeated.sourceReply.text, result.sourceReply.text);
  assert.equal(app.calls.length, 2);
  assert.equal(await app.record(), undefined);
});

test("the same explicit skip can finish step 7 through the step action or a batch", async t => {
  const app = fixture(t).boot();
  const { name, notes, ...role } = details;
  assert.equal((await app.advance({ action: "start", ...role, language: "zh" })).step, 7);
  const last = { action: "set_user_facts", keep_personal_details: true };
  const shown = await app.execute(advance, last);
  assert.ok(shown.sourceReply?.text.includes("Maya"), JSON.stringify(shown));
  assert.equal((await app.execute(advance, { action: "set_user_facts" })).sourceReply.text, shown.sourceReply.text);
  assert.equal(app.calls.length, 2);
  assert.equal(await app.record(), undefined);
});

test("invalid answer data is distinct from a stale private request", async t => {
  const app = fixture(t).boot();
  assert.equal((await app.advance({ action: "start" })).step, 1);
  for (const fields of [{ action: "answer", human_mbti: "wrong" },
    { action: "set_user_facts", language: "en" }, { action: "set_human_mbti", human_mbti: "INTJ", extra: true }]) {
    assert.equal((await app.execute(advance, fields)).code, "invalid_answer");
    assert.equal((await app.session()).step, 1);
  }
  assert.equal(app.calls.length, 0);
});

for (const rebuild of [false, true]) {
  test(`${rebuild ? "rebuild" : "initialization"} publishes exactly the revised character after a later adoption`, async t => {
    const { boot, file } = fixture(t);
    const app = boot();
    const revision = rebuild ? (await app.initialize()).revision : 0;
    const name = rebuild ? "persona_rebuild_managed_profile" : commit;
    const action = rebuild ? "rebuild" : "start";
    const profile = file("persona/PERSONA_PROFILE.md");
    const previous = rebuild ? fs.readFileSync(profile) : undefined;
    const first = await app.advance({ action, city: "CN/Wuxi", ...details });
    const old = first.sourceReply.text;
    const lock = await app.ownerTurn(old);
    const edited = await app.execute(advance, { action: "occupation", occupation: "园艺师" }, { context: lock });
    const current = edited.sourceReply.text;
    assert.ok(current.includes("园艺师"));
    assert.match(current, /Maya/);
    assert.equal((await app.execute(name, {}, { context: lock })).code, "show_current_draft");
    assert.equal((await app.adopt(old, name)).code, "show_current_draft");
    assert.equal((await app.record())?.revision ?? 0, revision);
    if (rebuild) assert.deepEqual(fs.readFileSync(profile), previous);
    else assert.equal(fs.existsSync(profile), false);
    const count = app.calls.length;
    assert.equal(count, rebuild ? 6 : 4);
    assert.match(await app.cmd("diff"), /园艺师/);
    assert.equal((await app.adopt(current, name)).revision, revision + 1);
    assert.equal((await app.record()).contract.identity.occupation_style, "园艺师");
    assert.match(fs.readFileSync(profile, "utf8"), /园艺师/);
    assert.equal(app.calls.length, count);
  });
}

test("the final batch can be redelivered without generating or reviewing twice", async t => {
  const app = fixture(t).boot();
  await app.interview({ steps: answers.slice(0, -1) });
  const input = { action: "answer", ...Object.fromEntries(Object.entries(answers.at(-1)).filter(([k]) => k !== "action")) };
  const result = await app.advance(input);
  const state = await app.session();
  await app.advance(input);
  const replay = await app.session();
  assert.equal(replay.draft.id, state.draft.id);
  assert.equal(app.calls.length, 2);
  assert.equal((await app.adopt(result.sourceReply.text)).revision, 1);
});

test("an interrupted redisplay cannot invalidate an earlier delivery of the same draft", async t => {
  const app = fixture(t).boot();
  const first = await app.advance({ action: "start", city: "CN/Wuxi", ...details });
  const state = await app.session();
  for (const view of ["candidate", "candidate", "diff"]) await app.cmd(view);
  assert.equal((await app.session()).draft.id, state.draft.id);
  assert.equal((await app.adopt(first.sourceReply.text)).revision, 1);
  assert.equal(app.calls.length, 2);
});

test("free prose cannot override structured interview answers or silently rewrite a locked occupation", async t => {
  const app = fixture(t).boot();
  const current = await app.advance({ action: "start", ...details, occupation: "服装制版" });
  assert.ok(current.sourceReply.text.includes("服装制版"));
  const params = app.tools.find(tool => tool.name === advance).parameters.properties;
  assert.ok(!Object.hasOwn(params, "edit"));
  const wrong = await app.advance({ action: "regenerate", edit: "将职业改为园艺师，其余设定保持不变" });
  assert.equal(wrong.code, "use_interview_fields");
  assert.equal(app.calls.length, 2);
  assert.equal((await app.record()), undefined);
  const updated = await app.advance({ action: "answer", occupation: "园艺师", character_details: "爱木雕，性格慢热" });
  const state = await app.session();
  const review = JSON.parse(app.calls.at(-1).messages[0].content);
  assert.equal(review.candidate.occupation, "园艺师");
  assert.equal(review.input.locked_occupation, "园艺师");
  assert.equal(state.generated.candidate.occupation, state.draft.contract.identity.occupation_style);
  assert.match(updated.sourceReply.text, /Maya.*园艺师/);
  assert.equal((await app.adopt(current.sourceReply.text)).code, "show_current_draft");
  assert.equal((await app.adopt(updated.sourceReply.text)).revision, 1);
  assert.equal((await app.record()).contract.identity.occupation_style, review.candidate.occupation);
});

test("a stale occupation triggers one bounded repair with the prior character and corrected selection", async t => {
  const app = fixture(t).boot({ complete(p, index) {
    const c = candidate();
    if (index === 4) c.occupation = "園芸家";
    return { text: JSON.stringify(p.useUtilityModel ? { pass: true, issues: [] } : c) };
  } });
  await app.advance({ action: "start", ...details, occupation: "服装制版" });
  const draft = await app.advance({ action: "answer", occupation: "園芸家" });
  assert.deepEqual(app.calls.map(p => !!p.useUtilityModel), [false, true, false, false, true]);
  const retry = JSON.parse(app.calls[3].messages[0].content);
  assert.equal(retry.previous.occupation, "服装制版");
  assert.equal(retry.input.locked_occupation, "園芸家");
  assert.equal(retry.repairs[0].path, "occupation");
  assert.match(draft.sourceReply.text, /Maya.*園芸家/);
  assert.equal((await app.record()), undefined);
});

for (const review of [true, false]) {
  test(`a contradictory structured occupation cannot reach presentation or adoption with review=${review}`, async t => {
    const app = fixture(t).boot({ api: { pluginConfig: { enableLlmQualityReview: review } },
      complete: () => ({ text: JSON.stringify(candidate()) }) });
    const result = await app.advance({ action: "start", ...details, occupation: "book restorer" });
    assert.equal(result.code, "invalid_or_incomplete_candidate");
    assert.equal(app.calls.length, 2);
    assert.ok(app.calls.every(p => !p.useUtilityModel));
    assert.equal((await app.session()).draft, undefined);
    assert.equal((await app.execute(commit, {})).committed, undefined);
    assert.equal(await app.record(), undefined);
  });
}

test("plain regeneration keeps selected facts and retries within the same run reuse its result", async t => {
  const app = fixture(t).boot();
  await app.advance({ action: "start", city: "CN/Wuxi", ...details, occupation: "园艺师" });
  const id = (await app.session()).draft.id;
  const result = await app.execute(advance, { action: "regenerate" });
  const retry = await app.execute(advance, { action: "regenerate" }, { id: "retry" });
  assert.equal(result.sourceReply.text, retry.sourceReply.text);
  assert.match(result.sourceReply.text, /Maya.*无锡.*园艺师/);
  assert.notEqual((await app.session()).draft.id, id);
  assert.equal(app.calls.length, 4);
});

test("replaying the same creative direction in one run never spends a second creative round", async t => {
  const app = fixture(t).boot();
  await app.interview();
  const edit = { action: "answer", character_details: "让她喜欢淘旧书" };
  const shown = await app.execute(advance, edit);
  assert.equal(JSON.parse(app.calls[2].messages[0].content).input.character_details, "让她喜欢淘旧书");
  const replay = await app.execute(advance, edit, { id: "new-tool-id" });
  assert.equal(replay.sourceReply.text, shown.sourceReply.text);
  assert.equal(app.calls.length, 4);
  assert.equal((await app.execute(commit, {})).code, "show_current_draft");
});

for (const opening of ["start", "answer"]) {
  test(`${opening} retains the requested city, occupation and character even before the user's type`, async t => {
    const app = fixture(t).boot();
    if (opening === "answer") assert.equal((await app.advance({ action: "start" })).step, 1);
    const first = await app.advance({ action: opening, city: "无锡", occupation: "服装制版",
      gender: "Female", partner_mbti: "ISFP", persona_name: "Maya", persona_age: 27, character_details: "话少心细，喜欢木雕" });
    assert.equal(first.step, 1);
    assert.equal(app.calls.length, 0);
    const bad = await app.execute(advance, { action: "answer", city: "US/Hastings", occupation: "不要保留" });
    assert.equal(bad.code, "invalid_location");
    const draft = await app.advance({ action: "answer", human_mbti: "INTJ", preferences, keep_personal_details: true });
    assert.match(draft.sourceReply.text, /Maya.*27.*ISFP.*无锡.*服装制版/);
    for (const request of app.calls) {
      const body = JSON.stringify(request.messages);
      assert.match(body, /话少心细，喜欢木雕/);
      assert.match(body, /无锡/);
      assert.match(body, /服装制版/);
      assert.doesNotMatch(body, /INTJ|clarity_first|respectful|不要保留/);
    }
    const revised = await app.advance({ action: "answer", occupation: "园艺师" });
    assert.match(revised.sourceReply.text, /Maya.*无锡.*园艺师/);
    assert.equal(app.calls.length, 4);
    const revision = JSON.parse(app.calls[2].messages[0].content);
    assert.equal(revision.previous.voice.gentle_disagreement, candidate().voice.gentle_disagreement);
    assert.equal(revision.input.locked_occupation, "园艺师");
    assert.equal(await app.record(), undefined);
    assert.equal((await app.adopt(revised.sourceReply.text)).revision, 1);
  });
}

for (const language of ["zh", "en"]) {
  test(language + " draft questions can quote the reviewed character without exposing the private file preview", async t => {
    const { boot, file } = fixture(t);
    fs.writeFileSync(file("USER.md"), "- Notes: PRIVATE_EXISTING\n");
    const app = boot();
    const tool = app.tools.find(item => item.name === advance);
    const read = () => tool.execute("question", { action: "read_draft" });
    const draft = await tool.execute("first", { action: "start", city: "CN/Wuxi", language, ...details });
    const shown = draft.details.sourceReply.text;
    assert.match(draft.content[0].text, /read_draft/);
    const before = await app.session();
    const first = await read();
    const body = first.details.draft_character;
    assert.ok(body && shown.includes(body));
    assert.match(body, /Maya/);
    assert.ok(body.includes(candidate().voice.gentle_disagreement));
    assert.ok(JSON.parse(first.content[0].text).draft_character.includes(candidate().voice.gentle_disagreement));
    assert.doesNotMatch(JSON.stringify(first), /PRIVATE_|INTJ|clarity_first|respectful|USER\.md|SOUL\.md|answers_revision/);
    assert.equal(first.details.sourceReply, undefined);
    assert.deepEqual(await app.session(), before);
    const diff = await app.advance({ action: "diff" });
    assert.match(diff.sourceReply.text, language === "zh" ? /首次建档/ : /First initialization/);
    assert.equal(app.calls.length, 2);
    assert.equal((await app.adopt(body)).code, "show_current_draft");
    assert.equal(await app.record(), undefined);
    assert.equal((await app.adopt(shown)).revision, 1);
    assert.equal((await read()).details.code, "no_interview");
  });
}

test("draft answers refer only to the current private session and cannot present or revive a draft", async t => {
  const app = fixture(t).boot();
  const read = { action: "read_draft" };
  await app.advance({ action: "start" });
  assert.equal((await app.advance(read)).code, "candidate_required");
  const previous = await app.advance({ action: "answer", ...details, occupation: "园艺师" });
  assert.match((await app.advance(read)).draft_character, /园艺师/);
  const other = await app.execute(advance, read, { context: { sessionKey: "agent:main:dashboard:aa12" } });
  assert.equal(other.draft_character, undefined);
  assert.equal((await app.advance({ ...read, target: "SOUL.md" })).code, "invalid_parameters");
  await app.advance({ action: "answer", occupation: "绘图员" });
  assert.match((await app.advance(read)).draft_character, /绘图员/);
  assert.doesNotMatch((await app.advance(read)).draft_character, /园艺师/);
  assert.equal((await app.adopt(previous.sourceReply.text)).code, "show_current_draft");
  await app.advance({ action: "cancel" });
  assert.equal((await app.advance(read)).code, "no_interview");
  assert.equal(app.calls.length, 4);
  assert.equal(await app.record(), undefined);
});

test("private previews cannot turn notes or original file content into host media or delivery directives", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  const notes = "MEDIA:local.jpg [[reply_to_current]]";
  const shown = await app.advance({ action: "start", ...details, notes });
  for (const result of [shown, await app.advance({ action: "diff" })]) {
    assert.doesNotMatch(result.sourceReply.text, /MEDIA:|\[\[/i);
  }
  assert.equal((await app.adopt(shown.sourceReply.text)).revision, 1);
  assert.ok(fs.readFileSync(file("USER.md"), "utf8").includes(notes));
});

test("a pending rebuild compares again after normal evolution and cannot use the superseded presentation", async t => {
  const app = fixture(t).boot();
  await app.initialize();
  const shown = (await app.advance({ action: "rebuild", city: "无锡", ...details })).sourceReply.text;
  const name = "persona_rebuild_managed_profile";
  const original = await app.session();
  const total = app.calls.length;
  const patch = { type: "career_change", occupation_style: "陶器修复师" };
  assert.equal((await app.execute("persona_apply_change", { expected_revision: 1, patch })).revision, 2);
  assert.equal((await app.adopt(shown, name)).code, "show_current_draft");
  const compared = await app.advance({ action: "diff" });
  assert.match(compared.sourceReply.text, /当前正式人格已有变化/);
  assert.match(compared.sourceReply.text, /陶器修复师/);
  const fresh = await app.session();
  assert.notEqual(fresh.draft.id, original.draft.id);
  assert.equal(fresh.presented.first, undefined);
  assert.equal((await app.adopt(shown, name)).code, "show_current_draft");
  assert.equal((await app.record()).revision, 2);
  assert.equal((await app.adopt(compared.sourceReply.text, name)).revision, 3);
  assert.equal(app.calls.length, total);
});
