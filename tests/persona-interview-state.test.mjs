import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { candidate, answers } from "./helpers/candidate.mjs";

const tool = "persona_interview_advance";

test("a normal message, quotation, denial or unsupported language cannot start an interview or suppress other plugins", async t => {
  const app = fixture(t).boot();
  for (const text of ["初始化人格", "别重置人格", "They said /persona init", "Je refuse.", "བཀྲ་ཤིས་"]) {
    assert.equal(await app.hooks.get("before_prompt_build")({ currentUserMessage: text }, app.invocation), undefined);
  }
  for (const action of ["start", "confirm_overwrite", "preflight", "read_reference", "cancel", "confirm_preview"]) {
    assert.equal((await app.execute(tool, { action, confirmed: true })).ok, false);
  }
  assert.equal(await app.session(), undefined);
  assert.equal(app.calls.length, 0);
  assert.equal(app.hooks.has("after_tool_call"), false);
});

test("the initial notice is shown once. Only a matching explicit owner command can replace or cancel", async t => {
  const { boot, file } = fixture(t);
  fs.writeFileSync(file("MEMORY.md"), "private");
  const app = boot();
  const first = await app.cmd("init");
  assert.match(first, /旧对话/);
  assert.match(first, /主会话.*后台.*访谈/);
  assert.equal((await app.session()).step, 1);
  const old = await app.session();
  assert.doesNotMatch(await app.cmd("resume"), /旧对话/);
  assert.doesNotMatch(await app.cmd("init --rebuild"), /旧对话/);
  for (const context of [{ senderIsOwner: false }, { sessionId: "wrong" }, { channel: "group" },
    { assertOwnerCurrent: undefined }, { senderId: "different" }, { agentId: undefined }]) {
    await app.cmd("cancel", context);
    assert.deepEqual(await app.session(), old);
  }
  await app.cmd("cancel");
  assert.equal(await app.session(), undefined);
  const english = await app.cmd("init --en");
  assert.match(english, /Old conversations/);
  assert.match(english, /chat.*background.*interview/i);
  assert.notEqual((await app.session()).interview_id, old.interview_id);
});

test("answers are conditional on the current revision even on redelivery or another session", async t => {
  const scope = fixture(t);
  const app = scope.boot();
  await app.cmd("init");
  const one = { action: "set_human_mbti", human_mbti: "INFP" };
  const results = await Promise.all([app.execute(tool, one), app.execute(tool, one)]);
  assert.equal(results.filter(r => r.step === 2).length, 2);
  assert.equal((await app.session()).answers_revision, 2);
  const other = scope.boot({ context: { sessionId: "different" } });
  assert.equal((await other.execute(tool, one)).ok, false);
  assert.equal(await other.session(), undefined);
});

test("cancellation stops an in-flight call and a late response cannot recreate the old session", async t => {
  const entered = Promise.withResolvers();
  const provider = Promise.withResolvers();
  const app = fixture(t).boot({ complete: () => { entered.resolve(); return provider.promise; } });
  await app.interview({ steps: answers.slice(0, -1) });
  const data = answers.at(-1);
  const pending = app.execute(tool, data);
  await entered.promise;
  assert.equal((await app.execute(tool, data)).step, 8);
  assert.equal(app.calls.length, 1);
  await app.cmd("cancel");
  await app.cmd("init");
  const replacement = await app.session();
  assert.equal(app.calls[0].signal.aborted, true);
  provider.resolve({ text: JSON.stringify(candidate()) });
  assert.equal((await pending).ok, false);
  assert.deepEqual(await app.session(), replacement);
  assert.equal(await app.record(), undefined);
});

test("warm restart never infers an orphaned payment from an empty in-process map", async t => {
  const { boot } = fixture(t);
  const entered = Promise.withResolvers();
  const initial = boot({ complete: async () => { entered.resolve(); return new Promise(() => {}); } });
  await initial.interview({ steps: answers.slice(0, -1) });
  const data = answers.at(-1);
  const pending = initial.execute(tool, data);
  await entered.promise;
  const resumed = boot();
  assert.equal((await resumed.advance({ action: "draft" })).code, "already_running");
  initial.dispose();
  await pending;
  assert.equal((await resumed.execute(tool, data)).step, 8);
  assert.equal(resumed.calls.length, 0);
});
