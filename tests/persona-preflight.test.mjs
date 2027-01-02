import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Ajv from "ajv";
import { drawSample } from "../dist/src/sampling/persona_sample.js";
import { lockedIdentity } from "../dist/src/interview/drafting.js";
import { patchIdentityManagedFields } from "../dist/src/profile/identity_card.js";
import { hash, maxBytes } from "../dist/src/profile/workspace_files.js";
import { PROFILE } from "../dist/src/profile/workspace_draft.js";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { answers, candidate } from "./helpers/candidate.mjs";

const tool = "persona_interview_advance";
const commit = "persona_commit_initialization";

test("preflight is private, existing content is preserved until the user decides how it should change", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  for (const name of ["MEMORY.md", "SOUL.md", "USER.md", "IDENTITY.md"]) fs.writeFileSync(file(name), "PRIVATE_" + name);
  const start = await app.cmd("init");
  assert.match(start, /主会话.*后台.*访谈/);
  assert.doesNotMatch(start, /PRIVATE_|closeness_preference|human_mbti/);
  await app.interview({ start: false });
  const conflict = await app.advance({ action: "draft" });
  assert.equal(conflict.file, "SOUL.md");
  assert.doesNotMatch(JSON.stringify(conflict), /PRIVATE_/);
  for (const action of ["read_reference", "preflight", "regenerate_draft", "confirm_preview"]) {
    assert.equal((await app.advance({ action, confirmed: true, reference: "soul_template" })).ok, false);
  }
  assert.equal((await app.execute(commit, { profile: "raw", projections: {} })).ok, false);
  assert.equal(app.calls.length, 0);
  assert.equal(await app.record(), undefined);
  const shown = await app.advance({ action: "keep_soul", target: "SOUL.md" });
  assert.match(shown.sourceReply.text, /保留现有 SOUL/);
  assert.equal((await app.adopt(shown.sourceReply.text)).synchronized, true);
  assert.equal(fs.readFileSync(file("SOUL.md"), "utf8"), "PRIVATE_SOUL.md");
  assert.equal(fs.readFileSync(file("MEMORY.md"), "utf8"), "PRIVATE_MEMORY.md");
  assert.doesNotMatch(JSON.stringify(app.calls), /PRIVATE_/);
});

test("each tool schema is closed. Adoption never takes a token, body or approval", t => {
  const app = fixture(t).boot();
  const ajv = new Ajv();
  for (const { name, parameters } of app.tools) {
    assert.equal(parameters.type, "object");
    assert.equal(parameters.additionalProperties, false);
    const validate = ajv.compile(parameters);
    if ([commit, "persona_rebuild_managed_profile"].includes(name)) {
      assert.equal(validate({}), true);
      for (const bad of [{ draft_id: "id" }, { approved: true }, { profile: "raw" }]) assert.equal(validate(bad), false);
    }
    if (name === "persona_apply_change") assert.deepEqual(parameters.required, ["expected_revision", "patch"]);
  }
});

for (const [init, title] of [["init --city CN/Wuxi", /人格草稿/], ["init --en --city CN/Wuxi", /Persona draft/]]) {
  test(`final answer shows the draft in the interview language for ${init}`, async t => {
    const app = fixture(t).boot();
    await app.interview({ init, steps: answers.slice(0, -1) });
    assert.equal(app.calls.length, 0);
    const result = await app.advance(answers.at(-1));
    assert.match(result.sourceReply.text, title);
    const item = await app.review();
    assert.equal(item.shown, result.sourceReply.text);
    assert.equal(item.draft.id, (await app.session()).draft.id);
    assert.equal(app.calls.length, 2);
    for (const stale of ["preview", "approve " + item.draft.id, "generate " + item.draft.id, "allow-once"]) {
      const reply = await app.send(stale);
      assert.equal(reply.continueAgent, undefined);
      assert.doesNotMatch(reply.text, /\/persona (generate|approve)/);
    }
    assert.equal(await app.record(), undefined);
    assert.equal((await app.apply(item)).revision, 1);
  });
}

test("WebChat retains every diff page with complete Unicode text, backup matches the selected file", async t => {
  const { boot, file } = fixture(t);
  const existing = "旧资料\n" + "🧵".repeat(13_000) + "\nEnd of the original text.";
  fs.writeFileSync(file("SOUL.md"), existing);
  const app = boot();
  await app.interview({ init: "init --en --city CN/Wuxi" });
  assert.equal(app.calls.length, 0);
  await app.advance({ action: "replace", target: "SOUL.md" });
  const item = await app.review();
  const pieces = [];
  let total = 1;
  for (let i = 1; i <= total; i++) {
    const page = i === 1 ? item.text : await app.cmd("diff " + i);
    assert.ok(page.length <= 8000 && page.isWellFormed());
    const start = page.lastIndexOf("\n");
    const marker = page.slice(start + 1);
    assert.ok(marker.includes("/persona diff "));
    total = Number(marker.split(" ")[0].split("/")[1]);
    assert.ok(Number.isSafeInteger(total) && total >= i && total < 20);
    pieces.push(page.slice(0, start));
  }
  assert.ok(total > 1);
  const { difference } = await import("../dist/src/runtime/persona_doctor.js");
  assert.equal(pieces.join(""), difference(app.scope.ws.dir, item.draft));
  assert.ok(pieces.join("").includes(existing));
  assert.equal((await app.advance({ action: "diff", page: total + 1 })).ok, false);
  assert.equal(await app.record(), undefined);
  assert.equal(app.calls.length, 2);
  assert.equal((await app.apply(item)).revision, 1);
  assert.equal(fs.readFileSync(file("persona/.backup-SOUL.md-" + hash(existing)), "utf8"), existing);
});

test("discovery hides known unsupported tools and execution requires the live original scope", async t => {
  const app = fixture(t).boot();
  assert.equal(app.factory({}).length, 6);
  for (const change of [
    { senderIsOwner: false }, { sessionKey: "agent:main:group:other" }, { workspaceDir: path.dirname(app.scope.ws.dir) },
    { messageChannel: "telegram" }, { backgroundRun: true }, { inputProvenance: { kind: "inter_session" } },
    { sandboxed: true }, { memoryAudience: { kind: "conversation" } }, { memoryFlush: true },
    { deliveryContext: { channel: "other" } }, { deliveryContext: { threadId: 0 } },
    { deliveryContext: { to: "somebody-else" } }, { deliveryContext: { accountId: "other" } },
    { deliveryContext: { deliveryIntent: { id: "out", kind: "outbound_queue" } } },
  ]) assert.equal(app.factory({ ...app.invocation, ...change }).length, 0, JSON.stringify(change));
  await app.interview({ steps: answers.slice(0, -1) });
  for (const context of [{ requesterSenderId: "other" }, { sessionId: "sibling" }, { inputProvenance: undefined },
    { agentId: undefined }, { runId: "" }, { assertInvocationCurrent: undefined }, { assertInvocationCurrent() { throw Error(); } }]) {
    assert.equal((await app.execute(tool, answers.at(-1), { context })).ok, false);
  }
  assert.equal(app.calls.length, 0);
  assert.equal((await app.execute(tool, answers.at(-1), { context: {
    assertInputCommitAllowed() { throw new Error("Not an attachment operation"); },
  } })).ok, true);
  assert.equal(app.calls.length, 2);
  assert.equal(await app.record(), undefined);
});

test("an aborted display, a quoted tool result or replayed input cannot adopt a private draft", async t => {
  const app = fixture(t).boot();
  const context = await app.ownerTurn();
  await app.interview({ steps: answers.slice(0, -1) });
  const shown = (await app.execute(tool, answers.at(-1), { context })).sourceReply.text;
  for (const extra of [{ message: { role: "user" } }, { message: { role: "toolResult" } },
    { message: { stopReason: "aborted" } }, { message: { stopReason: "error" } }, { repeat: true }]) {
    const next = await app.ownerTurn(shown, extra);
    assert.equal((await app.execute(commit, {}, { context: next })).code, "show_current_draft");
  }
  assert.equal(await app.record(), undefined);
  const next = await app.ownerTurn(shown);
  assert.equal((await app.execute("persona_rebuild_managed_profile", {}, { context: next })).ok, false);
  assert.equal((await app.execute(commit, {}, { context: next })).revision, 1);
  assert.equal((await app.execute(commit, {}, { context: next, id: "retry" })).revision, 1);
  assert.equal((await app.record()).revision, 1);
  assert.equal(app.calls.length, 2);
});

test("cancelling during rebuild preserves the original persona across restart", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  await app.initialize();
  const paths = [PROFILE, "SOUL.md", "IDENTITY.md", "USER.md"];
  const read = () => paths.map(p => fs.readFileSync(file(p)));
  const before = read();
  await app.interview({ init: "init --rebuild --en" });
  const item = await app.review();
  assert.deepEqual(read(), before);
  await app.advance({ action: "cancel" });
  app.dispose();
  const other = boot();
  for (const runtime of [app, other]) assert.equal((await runtime.apply(item)).ok, false);
  assert.deepEqual(read(), before);
  assert.equal((await other.record()).revision, 1);
  assert.equal(other.calls.length, 0);
});

test("known impossible writes do not trigger a creative request. A repaired destination works without a restart", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  fs.writeFileSync(file("USER.md"), "测".repeat(90_000));
  await app.interview();
  assert.equal(app.calls.length, 0);
  assert.equal((await app.advance({ action: "candidate" })).ok, false);
  fs.writeFileSync(file("USER.md"), "- Notes: retained");
  await app.generate();
  assert.equal((await app.submit()).synchronized, true);
  assert.equal(app.calls.length, 2);
});

test("stale managed fields block adoption, explicit replacement and independent edits survive", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  const card = file("IDENTITY.md");
  fs.writeFileSync(card, "- Name: OLD\n- Custom: ORIGINAL\n");
  await app.interview();
  assert.equal(app.calls.length, 0);
  const replace = () => app.advance({ action: "replace", target: "IDENTITY.md" });
  const first = (await replace()).sourceReply.text;
  const manual = "- Name: MANUAL\n- Custom: NEW\n";
  fs.writeFileSync(card, manual);
  assert.equal((await app.adopt(first)).code, "workspace_changed");
  assert.equal(await app.record(), undefined);
  assert.equal(fs.existsSync(file("SOUL.md")), false);
  const second = (await replace()).sourceReply.text;
  const withExtra = manual + "- Extension: LATER\n";
  fs.writeFileSync(card, withExtra);
  assert.equal((await app.adopt(second)).synchronized, true);
  assert.match(fs.readFileSync(card, "utf8"), /- Custom: NEW\n- Extension: LATER/);
  assert.equal(fs.readFileSync(file("persona/.backup-IDENTITY.md-" + hash(withExtra)), "utf8"), withExtra);
  assert.equal(app.calls.length, 2);
});

test("identity projection checks every generated field before a paid request", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  await app.interview({ steps: answers.slice(0, -1) });
  fs.writeFileSync(file("IDENTITY.md"), "- Name: Alice <!-- private -->");
  assert.equal((await app.advance(answers.at(-1))).code, "identity_projection_blocked");
  const state = await app.session();
  const locked = patchIdentityManagedFields("", lockedIdentity({ ...state, sample: drawSample(state) }));
  const roomForLockedOnly = locked + "x".repeat(maxBytes("IDENTITY.md") - Buffer.byteLength(locked) - 1);
  for (const content of [roomForLockedOnly, "- Vibe: ? <!-- retain -->", "- Creature: Old <!-- retain -->", "- Emoji: ! <!-- retain -->"]) {
    fs.writeFileSync(file("IDENTITY.md"), content);
    const response = await app.advance({ action: "draft" });
    assert.equal(response.code, "identity_projection_blocked");
    assert.equal(fs.readFileSync(file("IDENTITY.md"), "utf8"), content);
  }
  assert.equal(app.calls.length, 0);
  fs.writeFileSync(file("IDENTITY.md"), "<!-- private -->\n- Name: Alice\n");
  const shown = await app.advance({ action: "replace", target: "IDENTITY.md" });
  assert.equal((await app.adopt(shown.sourceReply.text)).revision, 1);
  assert.match(fs.readFileSync(file("IDENTITY.md"), "utf8"), /<!-- private -->\n- Name: Maya/);
  assert.equal(app.calls.length, 2);
});

test("stock host SOUL can be initialized, one edited line prevents automatic replacement", async t => {
  const stock = fs.readFileSync(new URL("../node_modules/openclaw/docs/reference/templates/SOUL.md", import.meta.url), "utf8")
    .split(/\r?\n---\r?\n/).at(-1).trim().replaceAll("\n", "\r\n") + "\r\n";
  const { boot, file } = fixture(t);
  const app = boot();
  fs.writeFileSync(file("SOUL.md"), stock + "User addition");
  await app.interview();
  assert.equal(app.calls.length, 0);
  fs.writeFileSync(file("SOUL.md"), stock);
  await app.generate();
  assert.equal((await app.submit()).revision, 1);
  assert.equal(fs.readFileSync(file("persona/.backup-SOUL.md-" + hash(stock)), "utf8"), stock);
});

for (const [target, content] of [[PROFILE, "Unmanaged"], ["SOUL.md", "Human edits"], ["IDENTITY.md", "- Name: Alice\n"]]) {
  test(`a new ${target} during generation stays untouched and the creative response is reusable`, async t => {
    const { boot, file } = fixture(t);
    const app = boot({ complete: p => {
      if (!p.useUtilityModel) {
        fs.mkdirSync(path.dirname(file(target)), { recursive: true });
        fs.writeFileSync(file(target), content);
      }
      return { text: JSON.stringify(p.useUtilityModel ? { pass: true, issues: [] } : candidate()) };
    } });
    await app.interview();
    assert.equal(await app.record(), undefined);
    assert.equal((await app.session()).draft, undefined);
    assert.equal(fs.readFileSync(file(target), "utf8"), content);
    const choice = await app.advance({ action: "replace", target: target === PROFILE ? "PROFILE" : target });
    assert.ok(choice.sourceReply?.text);
    assert.equal((await app.adopt(choice.sourceReply.text)).revision, 1);
    assert.equal(app.calls.length, 2);
  });
}

test("a known missing conversation reader prevents synthesis without blocking read-only drafts or direct evolution", async t => {
  const { boot } = fixture(t);
  const hooks = { allowConversationAccess: false };
  const app = boot({ api: { config: { plugins: { entries: { "persona-plugin": { hooks } } } } } });
  const offered = () => app.factory(app.invocation).map(tool => tool.name);
  assert.ok(!offered().includes(commit) && !offered().includes("persona_rebuild_managed_profile"));
  assert.ok(offered().includes("persona_apply_change") && offered().includes("persona_lifecycle_status"));
  await app.interview({ steps: answers.slice(0, -1) });
  assert.equal((await app.advance(answers.at(-1))).code, "draft_review_unavailable");
  assert.equal(app.calls.length, 0);
  assert.equal((await app.session()).step, 8);
  hooks.allowConversationAccess = true;
  const item = await app.generate();
  hooks.allowConversationAccess = false;
  const retained = await app.review();
  assert.equal(retained.shown, item.sourceReply.text);
  assert.equal((await app.apply(retained)).code, "not_available");
  assert.equal((await app.advance({ action: "regenerate" })).code, "draft_review_unavailable");
  assert.equal(await app.record(), undefined);
  hooks.allowConversationAccess = true;
  assert.equal((await app.apply(retained)).revision, 1);
  assert.equal(app.calls.length, 2);
  hooks.allowConversationAccess = false;
  const changed = await app.execute("persona_apply_change", {
    expected_revision: 1, patch: { type: "career_change", occupation_style: "漆器修复师" },
  });
  assert.equal(changed.revision, 2);
});

test("a reader lost after tool discovery leaves the answers intact and does not start a paid operation", async t => {
  const app = fixture(t).boot();
  await app.interview({ steps: answers.slice(0, -1) });
  const reader = app.api.runtime.subagent;
  app.api.runtime.subagent = undefined;
  assert.equal((await app.advance(answers.at(-1))).code, "draft_review_unavailable");
  assert.equal(app.calls.length, 0);
  app.api.runtime.subagent = reader;
  await app.generate();
  const preview = await app.review();
  const staleTool = app.factory(app.invocation).find(item => item.name === commit);
  app.api.runtime.subagent = undefined;
  assert.equal((await staleTool.execute("late", {})).details.code, "draft_review_unavailable");
  assert.equal(await app.record(), undefined);
  app.api.runtime.subagent = reader;
  assert.equal((await app.apply(preview)).revision, 1);
  assert.equal(app.calls.length, 2);
});

test("explicit global and per-agent restrictions defer generation and never prevent inspecting existing work", async t => {
  const { boot, workspaceDir } = fixture(t);
  const main = { workspace: workspaceDir };
  const config = { agents: { entries: { main, other: { tools: { deny: ["*"] } } } } };
  const app = boot({ api: { config } });
  await app.interview({ steps: answers.slice(0, -1) });
  config.tools = { deny: [commit] };
  assert.equal((await app.advance(answers.at(-1))).code, "write_unavailable");
  const generate = () => app.advance({ action: "draft" });
  for (const tools of [{ deny: ["group:plugins"] }, { deny: ["persona-plugin"] }, { allow: ["read", tool] },
    { profile: "minimal" }, { profile: "messaging", alsoAllow: [tool] }]) {
    config.tools = tools;
    assert.equal((await generate()).code, "write_unavailable");
  }
  config.tools = { profile: "minimal", allow: ["read", "persona-plugin"] };
  main.tools = { profile: "coding", deny: ["PERSONA_COMMIT_*"] };
  assert.equal((await generate()).code, "write_unavailable");
  assert.equal(app.calls.length, 0);
  main.tools = { profile: "coding" };
  assert.ok((await generate()).sourceReply.text);
  config.tools = { deny: [commit] };
  const item = await app.review();
  assert.ok(item.shown.includes("Maya"));
  assert.ok(item.text.includes("USER.md"));
  assert.equal((await app.apply(item)).code, "write_unavailable");
  config.tools = { profile: "full" };
  assert.equal((await app.apply(item)).revision, 1);
  main.tools = { deny: ["persona_rebuild_managed_profile"] };
  await app.interview({ init: "init --rebuild --city CN/Wuxi" });
  assert.equal((await generate()).code, "write_unavailable");
  assert.equal(app.calls.length, 2);
});

test("timeout changes preserve a reviewed candidate across reload", async t => {
  const { boot } = fixture(t);
  const app = boot();
  await app.interview();
  const item = await app.review();
  app.dispose();
  const restored = boot({ api: { pluginConfig: { llmSynthesisTimeoutMs: 110000, llmReviewTimeoutMs: 26000 } } });
  assert.equal((await restored.apply(item)).synchronized, true);
  assert.equal(restored.calls.length, 0);
});
