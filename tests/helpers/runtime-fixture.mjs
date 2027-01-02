import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { candidate, answers } from "./candidate.mjs";

const require = createRequire(import.meta.url);
const { registerPersonaPlugin } = require("../../dist/src/runtime/register_persona_plugin.js");
const { createInMemoryKeyedStoreV2 } = require("../../dist/src/storage/keyed_store_adapter.js");
const { commandScope } = require("../../dist/src/runtime/workspace_resolver.js");
const { completionTool } = require("../../dist/src/runtime/tool_policy.js");

export function fixture(t) {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v3-"));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  const stores = { lifecycleStore: createInMemoryKeyedStoreV2(), interviewStore: createInMemoryKeyedStoreV2() };
  const ctx = { workspaceDir, agentId: "main", sessionKey: "agent:main:main", sessionId: "session-id" };
  const file = name => path.join(workspaceDir, name);

  function boot(options = {}) {
    const calls = [];
    const complete = async p => {
      calls.push(p);
      if (options.complete) return options.complete(p, calls.length);
      if (p.useUtilityModel) return { text: JSON.stringify({ pass: true, issues: [] }) };
      const result = candidate();
      result.occupation = JSON.parse(p.messages[0].content).input.locked_occupation ?? result.occupation;
      return { text: JSON.stringify(result) };
    };
    const hooks = new Map();
    const rpc = new Map();
    const factories = [];
    let command;
    const agent = { resolveAgentWorkspaceDir: (cfg, id) => cfg?.agents?.entries?.[id]?.workspace ?? cfg?.agents?.defaults?.workspace ?? workspaceDir };
    const history = new Map();
    const subagent = {
      async getSessionMessages({ sessionKey, inputRunIds }) {
        const run = inputRunIds.at(-1);
        const turn = history.get(run);
        if (!turn || sessionKey !== turn.key) return { messages: [] };
        const inputReceipts = inputRunIds.map(runId => ({ runId, state: "consumed",
          consumedByEventId: turn.repeat ? "previous" : runId }));
        const inputs = inputRunIds.map(id => ({ role: "user", __openclaw: { id } }));
        return { inputReceipts, messages: [...inputs.slice(0, -1), ...turn.messages, inputs.at(-1)] };
      },
    };
    const api = {
      config: { agents: { defaults: { workspace: workspaceDir } } },
      runtime: { agent, subagent, llm: { complete } },
      registerCommand(cmd) { command = cmd.handler; },
      registerGatewayMethod(name, handler) { rpc.set(name, handler); },
      registerTool(fn) { factories.push(fn); },
      on(name, handler) { hooks.set(name, handler); },
      ...options.api,
    };
    const runtime = registerPersonaPlugin(api, options.stores ?? stores);
    const context = { ...ctx, ...options.context };
    const owner = { ...context, channel: "webchat", senderId: "owner", senderIsOwner: true, isAuthorizedSender: true, assertOwnerCurrent() {} };
    const invocation = {
      ...context, messageChannel: "webchat", requesterSenderId: "owner", senderIsOwner: true, runId: "run",
      inputProvenance: { kind: "external_user" }, assertInvocationCurrent() {}, assertInputCommitAllowed() {},
    };
    const factory = context => factories.map(f => f.create(context)).filter(Boolean);
    const tools = factory(invocation);
    const scope = commandScope(api, owner, runtime.active);
    const session = () => runtime.synthesis.sessions.read(scope);
    const record = () => runtime.synthesis.records.get(scope.ws.key);
    const send = (args, extra) => command({ ...owner, args, ...extra });
    const cmd = async (args, extra) => (await send(args, extra)).text;
    let sequence = 0;
    const execute = async (name, input, { id = "call", context, signal } = {}) => {
      const tool = (context ? factory({ ...invocation, ...context }) : tools).find(t => t.name === name);
      return tool ? (await tool.execute(id, input, signal)).details : { ok: false, code: "not_available" };
    };
    const advance = raw => execute("persona_interview_advance", raw, { context: { runId: "answer-" + ++sequence } });
    async function interview({ init = "init --city CN/Wuxi", steps = answers, start = true } = {}) {
      if (start) await cmd(init);
      for (const data of steps) {
        const result = await advance(data);
        if (!result.ok && !result.step && !result.code) assert.fail(JSON.stringify(result));
      }
      return session();
    }
    async function generate(verb) {
      const result = await advance({ action: verb === "regenerate" ? "regenerate" : "draft" });
      assert.ok(result.sourceReply?.text, JSON.stringify(result));
      return result;
    }
    async function review() {
      const result = await advance({ action: "candidate" });
      assert.ok(result.sourceReply?.text, JSON.stringify(result));
      const { draft } = await session();
      return { name: completionTool(draft.kind), draft, shown: result.sourceReply.text, text: await cmd("diff") };
    }
    async function ownerTurn(shown, extra = {}) {
      const runId = "owner-" + ++sequence;
      history.set(runId, { key: invocation.sessionKey, messages: shown ?
        [{ role: "assistant", content: [{ type: "text", text: shown }], ...extra.message }] : [], repeat: extra.repeat });
      return { ...invocation, runId };
    }
    async function adopt(shown, name = "persona_commit_initialization") {
      return execute(name, {}, { context: await ownerTurn(shown) });
    }
    const apply = item => adopt(item.shown, item.name);
    const submit = async () => apply(await review());
    async function initialize(options) {
      await interview(options);
      const outcome = await submit();
      assert.equal(outcome.synchronized, true, JSON.stringify(outcome));
      return record();
    }
    return { ...runtime, tools, hooks, factory, command, calls, session, record, send, cmd, execute, advance, interview,
      generate, review, ownerTurn, adopt, apply, submit, initialize, scope, rpc, invocation };
  }
  return { boot, workspaceDir, stores, ctx, file };
}
