import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { completeInterview } from "./helpers/interview.mjs";
import { fixture } from "./helpers/runtime-fixture.mjs";

const require = createRequire(import.meta.url);
const workspaceFiles = require("../dist/src/profile/workspace_files.js");
const { buildInteractionGuidance } = require("../dist/src/contracts/interaction_guidance.js");
const marker = "[PERSONA_INTERACTION_V1]";
const ownerDeviceId = "a".repeat(64);
const permissions = { allowConversationAccess: true, allowPromptModification: true, allowModelRequest: true };
const policy = (hooks) => ({ entries: { "persona-plugin": { hooks } } });
const request = (system = "baseline") => ({
  runtime: "embedded", requestKind: "turn", messages: [], payload: { instructions: system },
});

async function managed(t) {
  const scope = fixture(t);
  const boot = ({ api = {} } = {}) => scope.boot({
    api: { ...api, config: { agents: { defaults: { workspace: scope.workspaceDir } },
      plugins: policy({ ...permissions }), ...api.config } },
  });
  const app = boot();
  await completeInterview(app.tools);
  assert.equal((await app.submit()).ok, true);
  const base = { ...scope.ctx, trigger: "user", sessionKey: "agent:main:main" };
  const owner = { ...base, memoryAudience: { kind: "owner-private", agentId: "main" },
    assertMemoryAudienceCurrent() {} };
  const webchat = { ...base, channel: "webchat", requesterDeviceId: ownerDeviceId,
    chatId: base.sessionKey, senderId: "cli", channelContext: { sender: { id: "cli" } } };
  const prompt = async (ctx, runtime = app, text = "事情有点多") => {
    const turn = { runId: crypto.randomUUID(), ...ctx };
    const result = await runtime.hooks.get("before_prompt_build")({ currentUserMessage: text }, turn);
    if (!result) return;
    assert.ok(!result.prependSystemContext.includes(marker), "the stable system prefix must never pin user preferences");
    const updated = await runtime.hooks.get("before_model_request")?.(request(result.prependSystemContext), turn);
    if (updated) assert.equal(result.prependContext, undefined, "a turn must use only one delivery path");
    await runtime.hooks.get("agent_end")?.({ runId: turn.runId }, turn);
    return updated?.payload.instructions ?? [result.prependSystemContext, result.prependContext].filter(Boolean).join("\n");
  };
  return { ...scope, app, owner, webchat, prompt, boot };
}

test("J11 initialization enables the same actions without a device pin or any final request hook", async (t) => {
  const { boot, owner, prompt } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const rules = (await prompt(owner)).split(marker)[1];
  for (const plugins of [undefined, policy({}), policy({ ...permissions, allowModelRequest: false })]) {
    const original = structuredClone(plugins);
    const app = boot({ api: { config: { plugins } } });
    assert.equal(app.hooks.has("before_model_request"), false);
    const text = await prompt(owner, app);
    assert.equal(text.split(marker).length, 2);
    assert.ok(text.endsWith(marker + rules + "\n[/PERSONA_INTERACTION_V1]"));
    assert.match(text, /only to the user message they accompany/);
    assert.deepEqual(plugins, original);
  }
  assert.equal(read.mock.callCount(), 4);
});

test("J11 prompt and conversation policy and the preference opt-out remain effective", async (t) => {
  const { boot, owner, prompt } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  for (const options of [
    { config: { plugins: policy({ ...permissions, allowConversationAccess: false }) } },
    { config: { plugins: policy({ ...permissions, allowPromptModification: false }) } },
    { pluginConfig: { enableInteractionPreferences: false } },
    { pluginConfig: { enableInteractionPreferences: false }, config: { plugins: undefined } },
  ]) {
    const app = boot({ api: options });
    assert.equal(app.hooks.has("before_model_request"), false);
    const text = await prompt(owner, app);
    assert.match(text, /Never treat historical permission/);
    assert.ok(!text.includes(marker));
  }
  assert.equal(read.mock.callCount(), 0);
});

test("J06 defaults follow the current USER even in a resumed conversation with former projections", async (t) => {
  const { boot, owner, file } = await managed(t);
  const runtime = boot({ api: { config: { plugins: undefined } } });
  const history = [];
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const turn = async () => {
    const result = await runtime.hooks.get("before_prompt_build")({
      messages: history, currentUserMessage: "有点低落", continuity: { state: "resumed", history: "included" },
    }, { ...owner, sessionId: "same", runId: crypto.randomUUID() });
    history.push({ role: "user", content: result.prependContext + "\n有点低落" });
    assert.match(result.prependSystemContext, /Ignore all previous preference blocks/);
    return result.prependContext;
  };
  fs.writeFileSync(file("USER.md"), "- Support reception mode:\n  - closeness_preference: proactive");
  assert.match(await turn(), /one gentle, specific invitation/);
  fs.writeFileSync(file("USER.md"), "- Support reception mode:\n  - closeness_preference: reserved\n- Notes: PRIVATE_NOTE");
  const current = await turn();
  assert.match(current, /give space/);
  assert.doesNotMatch(current, /one gentle, specific invitation|PRIVATE_NOTE/);
  fs.writeFileSync(file("USER.md"), "- Support reception mode:\n  - version: 2\n  - closeness_preference: reserved");
  assert.equal(await turn(), undefined);
  fs.unlinkSync(file("USER.md"));
  assert.equal(await turn(), undefined);
  assert.equal(read.mock.callCount(), 4);
});

test("J09 the current tool owner can use private webchat without setting ownerDeviceId", async (t) => {
  const { webchat, owner, boot, prompt } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const runtime = boot({ api: { config: { plugins: undefined } } });
  const current = { ...webchat, sessionId: "s", runId: "r" };
  const requester = {
    agentId: current.agentId, workspaceDir: current.workspaceDir, sessionKey: current.sessionKey,
    sessionId: current.sessionId, runId: current.runId, messageChannel: "webchat", requesterSenderId: "cli",
    senderIsOwner: true, inputProvenance: { kind: "external_user" },
  };
  const active = async (turn = current) => (await prompt(turn, runtime)).includes(marker);
  assert.equal(await active(), false);
  for (const change of [
    { senderIsOwner: false }, { senderIsOwner: undefined }, { sessionKey: "agent:other:main" },
    { agentId: "other" }, { sessionId: "other" }, { workspaceDir: current.workspaceDir + "-elsewhere" },
    { messageChannel: "telegram" }, { requesterSenderId: "other" }, { agentAccountId: "other" },
    { inputProvenance: { kind: "inter_session" } }, { inputProvenance: { kind: "external_user", sourceTool: "send" } },
    { memoryAudience: { kind: "conversation" } }, { sandboxed: true }, { backgroundRun: {} },
  ]) {
    runtime.factory({ ...requester, ...change });
    assert.equal(await active(), false);
  }
  for (const sessionKey of ["agent:main:group:g", "agent:main:channel:c", "agent:main:thread:t"]) {
    runtime.factory({ ...requester, sessionKey });
    assert.equal(await active({ ...current, sessionKey, chatId: sessionKey }), false);
  }
  runtime.factory(requester);
  runtime.factory({ ...requester, senderIsOwner: false });
  runtime.factory(requester);
  assert.equal(await active({ ...owner, runId: "r", sessionId: "s" }), false);
  runtime.factory(requester);
  assert.equal(await active({ ...current, runId: "unrelated" }), false);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(await active(), true);
  assert.equal(await active(), false, "agent_end discards ownership");
  assert.equal(read.mock.callCount(), 1);
  const pinned = boot({ api: { pluginConfig: { ownerDeviceId: "b".repeat(64) } } });
  pinned.factory(requester);
  assert.ok(!(await prompt(current, pinned)).includes(marker), "an explicit device restriction still applies");
  const enhanced = boot();
  enhanced.factory(requester);
  assert.ok((await prompt(current, enhanced)).includes(marker));
});

test("J09 a channel owner still needs the matching private peer", async (t) => {
  const { webchat, boot, prompt } = await managed(t);
  const runtime = boot({ api: { config: { plugins: undefined } } });
  const direct = { ...webchat, channel: "telegram", sessionId: "s", runId: "r", chatId: "owner",
    sessionKey: "agent:main:telegram:direct:owner", senderId: "owner", channelContext: { sender: { id: "owner" } } };
  for (const [patch, allowed] of [
    [{}, true], [{ chatId: "other" }, false], [{ sessionKey: "agent:main:telegram:direct:other" }, false],
    [{ sessionKey: "agent:main:direct:owner" }, true],
    [{ sessionKey: "agent:main:discord:direct:owner" }, false], [{ messageProvider: "discord" }, false],
    [{ sessionKey: "agent:main:telegram:default:direct:owner" }, true],
    [{ sessionKey: "agent:main:telegram:work:direct:owner" }, false],
    [{ sessionKey: "agent:main:telegram:work:direct:owner", accountId: "work" }, true],
    [{ sessionKey: "agent:main:main" }, false], [{ sessionKey: "agent:main:main",
      channelContext: { chat: { id: "owner", type: "direct" } } }, true],
    [{ channelContext: { chat: { type: "group" } } }, false],
    [{ memoryAudience: { kind: "conversation", agentId: "main" } }, false],
  ]) {
    const turn = { ...direct, ...patch };
    runtime.factory({ ...turn, agentAccountId: turn.accountId, senderIsOwner: true,
      requesterSenderId: "owner", messageChannel: "telegram" });
    assert.equal((await prompt(turn, runtime)).includes(marker), allowed);
  }
});

test("J06/J09 stage once per run, recheck authority on retries and forget ended or replaced turns", async (t) => {
  const { app, owner, file, boot } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const start = app.hooks.get("before_prompt_build");
  const send = app.hooks.get("before_model_request");
  const end = app.hooks.get("agent_end");
  const first = { ...owner, runId: "first", sessionId: "s" };
  const second = { ...first, runId: "second" };
  const input = request();
  await start({}, first);
  fs.writeFileSync(file("USER.md"), "- Support reception mode:\n  - closeness_preference: reserved");
  await start({}, second);
  const delivered = await send(input, second);
  assert.match(delivered.payload.instructions, /give space/);
  assert.doesNotMatch((await send(input, first)).payload.instructions, /give space/);
  assert.deepEqual(await send(input, second), delivered);
  assert.equal(await send({ ...input, payload: delivered.payload }, second), undefined);
  assert.equal(input.payload.instructions, "baseline");
  for (const patch of [{ requestKind: "compaction" }, { requestKind: "background" },
    { requestKind: "side_question" }, { runtime: "cli" }, { payload: { unknown: true } }]) {
    assert.equal(await send({ ...input, ...patch }, second), undefined);
  }
  assert.equal(read.mock.callCount(), 2);
  await end({ success: false, runId: first.runId }, first);
  assert.equal(await send(input, first), undefined);
  assert.deepEqual(await send(input, second), delivered);
  await end({}, second);
  assert.equal(await send(input, second), undefined);
  for (const override of [{ sessionKey: "agent:main:group:private" }, { sessionId: "other" }, { agentId: "other" },
    { trigger: "heartbeat" }, { workspaceDir: "other" }, { senderId: "other" }, { turnTainted: true },
    { memoryAudience: undefined }, { assertMemoryAudienceCurrent() { throw new Error("expired"); } },
    { hookInvocation: { assertActive() { throw new Error("ended"); } } }]) {
    await start({}, first);
    assert.equal(await send(input, { ...first, ...override }), undefined);
    assert.equal(await send(input, first), undefined);
  }
  await start({}, first);
  await start({ currentUserMessage: "初始化人格" }, first);
  assert.equal(await send(input, first), undefined);
  const hooks = { ...permissions };
  const revoked = boot({ api: { config: { plugins: policy(hooks) } } });
  await revoked.hooks.get("before_prompt_build")({}, first);
  hooks.allowModelRequest = false;
  assert.equal(await revoked.hooks.get("before_model_request")(input, first), undefined);
});

test("J09 conflicting sender evidence at dispatch invalidates the staged turn", async (t) => {
  const { app, owner } = await managed(t);
  const start = app.hooks.get("before_prompt_build");
  const send = app.hooks.get("before_model_request");
  const ctx = { ...owner, runId: "test" };
  const external = { role: "user", provenance: { kind: "external_user" } };
  const denied = { ...external, __openclaw: { senderIsOwner: false } };
  for (const last of [denied, { ...external, senderIsOwner: false },
    { ...external, provenance: { kind: "inter_session" } }]) {
    await start({}, ctx);
    const messages = [external, last, { role: "user", runtimeContext: true }, { role: "assistant" }];
    assert.equal(await send({ ...request(), messages }, ctx), undefined);
    assert.equal(await send(request(), ctx), undefined);
  }
  await start({}, ctx);
  assert.ok(await send({ ...request(), messages: [denied, external] }, ctx));
});

test("J09 unfinished runs are bounded even if the host omits agent_end", async (t) => {
  const { app, owner } = await managed(t);
  const turn = (id) => ({ ...owner, runId: String(id) });
  for (let id = 0; id <= 128; id++) await app.hooks.get("before_prompt_build")({}, turn(id));
  const send = app.hooks.get("before_model_request");
  assert.equal(await send(request(), turn(0)), undefined);
  assert.ok(await send(request(), turn(1)));
  assert.ok(await send(request(), turn(128)));
});

test("J05/J06/J08 verified private chat reads once, refreshes without revision changes and never rewrites", async (t) => {
  const { app, owner, prompt, workspaceDir, file } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const record = () => app.lifecycleService.getRecord(workspaceDir);
  const before = await record();
  const memory = fs.readFileSync(file("MEMORY.md"));
  const old = await prompt(owner);
  assert.equal(old.split(marker).length, 2);
  assert.match(old, /current requests and boundaries first.*ordinary tasks directly.*older MEMORY.*without repeating/);
  assert.match(old, /Do not invent past effort, shared memories or feelings/);
  assert.equal(read.mock.callCount(), 1);
  const reserved = buildInteractionGuidance({ closeness_preference: "reserved" })[0];
  assert.ok(!old.includes(reserved));
  const user = "- Support reception mode:\n  - closeness_preference: reserved\n  - extra: PRIVATE_EXTRA\n- Notes: PRIVATE_NOTES";
  fs.writeFileSync(file("USER.md"), user);
  const fresh = await prompt(owner);
  assert.equal(read.mock.callCount(), 2);
  assert.ok(fresh.endsWith(reserved));
  assert.doesNotMatch(fresh, /PRIVATE_|Ask permission/);
  assert.equal(fresh.split("\n- ").length, 2);
  assert.equal(fs.readFileSync(file("USER.md"), "utf8"), user);
  for (const unavailable of ["- Notes:\n  - pacing: fast", "- Support reception mode:\n  - version: 2\n  - pacing: fast",
    "- Support reception mode:\n  - pacing: fast\n  - pacing: slow", Buffer.from([0xff])]) {
    fs.writeFileSync(file("USER.md"), unavailable);
    assert.equal(await prompt(owner), old.split("\n" + marker)[0]);
  }
  fs.unlinkSync(file("USER.md"));
  assert.equal(await prompt(owner), old.split("\n" + marker)[0]);
  assert.equal(fs.existsSync(file("USER.md")), false);
  assert.deepEqual(await record(), before);
  assert.deepEqual(fs.readFileSync(file("MEMORY.md")), memory);
});

test("C08/J09/J11 no USER access in unverified, group, forwarded, automated, unbound or disabled turns", async (t) => {
  const { owner, prompt, boot, workspaceDir } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const logs = [];
  const runtime = boot({ api: { logger: { debug: (line) => logs.push(line) } } });
  for (const override of [
    { trigger: undefined }, { trigger: "heartbeat" }, { trigger: "cron" }, { jobId: "j" },
    { sandboxed: true }, { turnTainted: true }, { turnTainted: "unknown" },
    { sessionKey: "agent:main:telegram:group:owner" }, { sessionKey: "agent:main:telegram:direct:other", senderId: "owner" },
    { sessionKey: "agent:other:main" }, { sessionKey: undefined }, { channelContext: { chat: { type: "group" } } },
    { agentId: undefined }, { workspaceDir: undefined }, { chatId: "group" },
    { inputProvenance: { kind: "inter_session" } }, { inputProvenance: { kind: "internal_system" } },
    { inputProvenance: { kind: "external_user", sourceSessionKey: "agent:other:main" } },
    { inputProvenance: { kind: "external_user", sourceTool: "sessions_send" } },
    { memoryAudience: undefined }, { memoryAudience: { kind: "conversation", agentId: "main" } },
    { memoryAudience: { kind: "owner-private", agentId: "other" } },
    { assertMemoryAudienceCurrent: undefined }, { assertMemoryAudienceCurrent() { throw new Error("PRIVATE_ERROR"); } },
    { hookInvocation: { cacheOnly: true } }, { hookInvocation: { assertActive() { throw new Error("PRIVATE_ERROR"); } } },
  ]) {
    const text = await prompt({ ...owner, ...override }, runtime);
    assert.match(text, /Never treat historical permission/);
    assert.ok(!text.includes(marker));
  }
  const other = boot({ api: { config: { agents: { defaults: { workspace: workspaceDir + "-other" } } } } });
  assert.ok(!(await prompt(owner, other)).includes(marker));
  assert.equal(await prompt(owner, boot({ api: { pluginConfig: { enablePromptInjection: false } } })), undefined);
  assert.equal(await prompt({ ...owner, workspaceDir: workspaceDir + "-unmanaged" }), undefined);
  assert.match(await prompt(owner, runtime, "初始化人格"), /PERSONA_INIT_TRIGGER/);
  assert.equal(read.mock.callCount(), 0);
  assert.doesNotMatch(logs.join(), /PRIVATE_ERROR/);
  const direct = { ...owner, sessionKey: "agent:main:telegram:direct:owner", senderId: "owner",
    inputProvenance: { kind: "external_user" } };
  assert.ok((await prompt(direct)).includes(marker));
  assert.equal(read.mock.callCount(), 1);
});

test("J09 paired device fallback is opt-in, limited to the exact main webchat and subordinate to host audience", async (t) => {
  const { webchat, prompt, boot } = await managed(t);
  const pinned = boot({ api: { pluginConfig: { ownerDeviceId } } });
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  assert.ok(!(await prompt(webchat)).includes(marker));
  for (const override of [
    { channel: "telegram" }, { channelId: "telegram" }, { messageProvider: "telegram" },
    { channelId: "agent:other:main" }, { requesterDeviceId: undefined }, { requesterDeviceId: "b".repeat(64) },
    { senderId: "other" }, { channelContext: undefined }, { chatId: "other" }, { chatId: undefined },
    { channelContext: { sender: { id: "cli" }, chat: { id: "other" } } },
    { sessionKey: "agent:main:group:x", chatId: "agent:main:group:x" },
    { sessionKey: "agent:main:probe", chatId: "agent:main:probe" },
    { memoryAudience: { kind: "conversation", agentId: "main" } },
    { memoryAudience: { kind: "owner-private", agentId: "main" } },
    { inputProvenance: { kind: "inter_session" } }, { sandboxed: true }, { trigger: "heartbeat" },
  ]) assert.ok(!(await prompt({ ...webchat, ...override }, pinned)).includes(marker));
  assert.equal(read.mock.callCount(), 0);
  assert.ok((await prompt(webchat, pinned)).includes(marker));
  const gateway = { ...webchat, channelId: webchat.sessionKey, messageProvider: "webchat" };
  assert.ok((await prompt(gateway, pinned)).includes(marker));
  assert.equal(read.mock.callCount(), 2);
});

test("a slash-command interview marks only the matching run, including after restart", async (t) => {
  const { boot, ctx } = fixture(t);
  const key = Symbol.for("openclaw.ecosystem.persona-interview-runs.v1");
  const input = { currentUserMessage: "你在干嘛？" };
  const first = boot();
  await first.command({ ...ctx, args: "init" });
  const resumed = boot();
  const prompt = resumed.hooks.get("before_prompt_build");
  const run = { ...ctx, runId: crypto.randomUUID() };
  const other = { ...ctx, runId: crypto.randomUUID(), sessionKey: "agent:main:other" };
  const answer = await prompt(input, run);
  assert.match(answer.prependSystemContext, /PERSONA_INTERVIEW_V2/);
  assert.match(answer.prependSystemContext, /current interview step only/);
  assert.match(answer.prependSystemContext, /never counts as a choice or consent/);
  assert.ok(globalThis[key].has(run.runId));
  await prompt(input, other);
  assert.equal(globalThis[key].has(other.runId), false);
  assert.equal(globalThis[key].has(run.runId), true);
  await resumed.hooks.get("agent_end")({ runId: run.runId }, ctx);
  assert.equal(globalThis[key].has(run.runId), false);
  const silent = boot({ api: { pluginConfig: { enablePromptInjection: false } } });
  assert.equal(await silent.hooks.get("before_prompt_build")(input, run), undefined);
  assert.equal(globalThis[key].has(run.runId), true);
  await silent.hooks.get("agent_end")({}, run);
  assert.equal(globalThis[key].has(run.runId), false);
});

test("J05/J13 active interview and pending projection take priority over private chat", async (t) => {
  const { app, owner, prompt, workspaceDir } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const record = await app.lifecycleService.getRecord(workspaceDir);
  const get = t.mock.method(app.lifecycleService, "getRecord");
  for (const patch of [{ pending_initialization: {} }, { projection_recovery: { pending_profile: true } },
    { projection_recovery: { pending_location: {} } }, { projection_recovery: { profile_synced_revision: 0 } }]) {
    get.mock.mockImplementationOnce(async () => ({ ...record, ...patch }));
    assert.ok(!(await prompt(owner)).includes(marker));
  }
  const tools = app.factory(owner);
  await tools.find((tool) => tool.name === "persona_interview_advance").execute("start", { action: "start", mode: "rebuild" });
  const text = await prompt(owner);
  assert.match(text, /PERSONA_INTERVIEW_V2/);
  assert.ok(!text.includes(marker));
  assert.equal(read.mock.callCount(), 0);
});

test("R09 Dashboard private chat injects USER.md preferences while group/cron/subagent/non-owner stay blocked", async (t) => {
  const { app, owner, webchat, prompt, boot } = await managed(t);
  const read = t.mock.method(workspaceFiles, "readWorkspaceUser");
  const dashboardKey = "agent:main:dashboard:550e8400-e29b-41d4-a716-446655440000";

  // 1. Dashboard session with verified owner-private audience injects preferences
  const dashboardOwner = { ...owner, sessionKey: dashboardKey };
  assert.ok((await prompt(dashboardOwner)).includes(marker));
  assert.equal(read.mock.callCount(), 1);

  // 2. Dashboard session with verified devicePin + senderId (audience absent) injects preferences
  const pinned = boot({ api: { pluginConfig: { ownerDeviceId } } });
  const dashboardPinned = {
    ...webchat,
    sessionKey: dashboardKey,
    chatId: dashboardKey,
    channelId: dashboardKey,
  };
  assert.ok((await prompt(dashboardPinned, pinned)).includes(marker));
  assert.equal(read.mock.callCount(), 2);

  // 3. Group, cron, subagent, malformed dashboard key, and non-owner remain blocked
  for (const blocked of [
    { ...owner, sessionKey: "agent:main:group:dashboard-550e8400-e29b-41d4-a716-446655440000" },
    { ...owner, sessionKey: "agent:main:cron:550e8400-e29b-41d4-a716-446655440000" },
    { ...owner, sessionKey: "agent:main:subagent:550e8400-e29b-41d4-a716-446655440000" },
    { ...owner, sessionKey: "agent:main:dashboard:not_valid_uuid!" },
    { ...owner, sessionKey: dashboardKey, memoryAudience: { kind: "conversation", agentId: "main" } },
    { ...owner, sessionKey: dashboardKey, memoryAudience: { kind: "owner-private", agentId: "other" } },
    { ...dashboardPinned, requesterDeviceId: "b".repeat(64) },
  ]) {
    assert.equal((await prompt(blocked, pinned)).includes(marker), false, blocked.sessionKey);
  }
  assert.equal(read.mock.callCount(), 2);

  // 4. Dashboard session without memoryAudience when channel is undefined and channelId is "dashboard"
  const dashboardChannelIdOnly = {
    ...webchat,
    channel: undefined,
    channelId: "dashboard",
    sessionKey: dashboardKey,
    chatId: dashboardKey,
  };
  assert.ok((await prompt(dashboardChannelIdOnly, pinned)).includes(marker));
  assert.equal(read.mock.callCount(), 3);

  // Conflicting chatId or missing devicePin/owner must still be rejected
  assert.equal(
    (await prompt({ ...dashboardChannelIdOnly, chatId: "other-chat" }, pinned)).includes(marker),
    false,
  );
  assert.equal(
    (await prompt({ ...dashboardChannelIdOnly, channelContext: { sender: { id: "cli" }, chat: { id: "other-chat" } } }, pinned)).includes(marker),
    false,
  );
  assert.equal(
    (await prompt({ ...dashboardChannelIdOnly, requesterDeviceId: undefined }, pinned)).includes(marker),
    false,
  );
  assert.equal(
    (await prompt(dashboardChannelIdOnly, app)).includes(marker),
    false,
  );
  assert.equal(read.mock.callCount(), 3);

  // 5. Real OpenClaw Dashboard WebChat passes channel="webchat", channelId="webchat", chatId="webchat"
  const liveDashboardOwner = {
    ...owner,
    sessionKey: dashboardKey,
    channel: "webchat",
    messageProvider: "webchat",
    channelId: "webchat",
    chatId: "webchat",
    senderId: "gateway-owner",
  };
  assert.ok((await prompt(liveDashboardOwner)).includes(marker));
  assert.equal(read.mock.callCount(), 4);

  // Non-webchat channel with chatId="webchat" or conflicting chatId="group" must still be blocked
  assert.equal(
    (await prompt({ ...liveDashboardOwner, channel: "telegram", messageProvider: "telegram" })).includes(marker),
    false,
  );
  assert.equal(
    (await prompt({ ...liveDashboardOwner, chatId: "group" })).includes(marker),
    false,
  );
  assert.equal(read.mock.callCount(), 4);

  // 6. Real OpenClaw main WebChat (agent:main:main) also passes channel="webchat", channelId="webchat", chatId="webchat"
  const liveMainWebchatOwner = {
    ...owner,
    sessionKey: "agent:main:main",
    channel: "webchat",
    messageProvider: "webchat",
    channelId: "webchat",
    chatId: "webchat",
    senderId: "gateway-owner",
  };
  assert.ok((await prompt(liveMainWebchatOwner)).includes(marker));
  assert.equal(read.mock.callCount(), 5);

  const liveMainWebchatPinned = {
    ...webchat,
    sessionKey: "agent:main:main",
    channel: "webchat",
    messageProvider: "webchat",
    channelId: "webchat",
    chatId: "webchat",
  };
  assert.ok((await prompt(liveMainWebchatPinned, pinned)).includes(marker));
  assert.equal(read.mock.callCount(), 6);

  // Non-webchat channel or conflicting chatId on main route must remain blocked
  assert.equal(
    (await prompt({ ...liveMainWebchatOwner, channel: "telegram", messageProvider: "telegram" })).includes(marker),
    false,
  );
  assert.equal(
    (await prompt({ ...liveMainWebchatPinned, chatId: "other" }, pinned)).includes(marker),
    false,
  );
  assert.equal(read.mock.callCount(), 6);
});
