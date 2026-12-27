import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { buildValidDraftFiles } from "./persona-draft-fixture.mjs";
import { commitInput, withSample } from "./interview.mjs";

const require = createRequire(import.meta.url);
const { registerPersonaV2Plugin } = require("../../dist/src/runtime/register_persona_plugin.js");
const { createInMemoryKeyedStoreV2 } = require("../../dist/src/storage/keyed_store_adapter.js");

export function fixture(t) {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-recovery-"));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  const stores = { lifecycleStore: createInMemoryKeyedStoreV2(), interviewStore: createInMemoryKeyedStoreV2() };
  const ctx = { workspaceDir, agentId: "main", sessionKey: "agent:main:recovery" };
  function boot(options = {}) {
    let command;
    let factory;
    const hooks = new Map();
    const runtime = registerPersonaV2Plugin({
      config: { agents: { defaults: { workspace: workspaceDir } } },
      runtime: {},
      registerCommand(cmd) { command = cmd.handler; },
      registerTool(fn) { factory = fn; },
      on(name, handler) { hooks.set(name, handler); },
      ...options.api,
    }, options.stores ?? stores);
    const tools = factory(ctx);
    return {
      ...runtime, tools, hooks, factory,
      command,
      cmd: async (args, context = ctx) => JSON.parse((await command({ ...context, args })).text),
      execute: async (name, input) => (await tools.find((tool) => tool.name === name).execute("call", input)).details,
      submit: async (files = buildValidDraftFiles(), rebuild = false) => {
        const name = rebuild ? "persona_rebuild_managed_profile" : "persona_commit_initialization";
        const state = await runtime.interviewManager.getState(ctx.sessionKey);
        return (await tools.find((tool) => tool.name === name).execute("submit", commitInput(withSample(files, state ?? {})))).details;
      },
    };
  }
  return { boot, workspaceDir, stores, ctx, file: (name) => path.join(workspaceDir, name) };
}
