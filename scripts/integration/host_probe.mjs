import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commitInput, completeInterview, withSample } from "../../tests/helpers/interview.mjs";
import { buildValidDraftFiles } from "../../tests/helpers/persona-draft-fixture.mjs";
import { pluginConfig, pluginId } from "./host_config.mjs";

async function hostExport(dist, prefixes, name) {
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const files = fs
    .readdirSync(dist)
    .filter((n) => prefixList.some((p) => n.startsWith(p)) && /\.(?:mjs|js)$/.test(n));
  for (const file of files) {
    const source = fs.readFileSync(path.join(dist, file), "utf8");
    if (!source.includes(name)) continue;
    const alias =
      source.match(new RegExp(`\\b${name} as ([\\w$]+)`))?.[1] ||
      source.match(new RegExp(`([\\w$]+) as ${name}\\b`))?.[1];
    const mod = await import(pathToFileURL(path.join(dist, file)).href);
    const resolved = mod[name] || (alias ? mod[alias] : undefined);
    if (typeof resolved === "function") return resolved;
  }
  throw new Error(`Required OpenClaw host export missing: ${name}`);
}

export async function runHostProbe(hostRoot, pluginRoot, workspaceDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, "package.json"), "utf8"));
  assert.deepEqual(pkg.dependencies, {});
  const docs = path.join(pluginRoot, "docs");
  assert.ok(fs.statSync(path.join(docs, "README.md")).size > 0);
  const verifier = path.join(docs, "protocols", "interaction-preferences", "v1", "examples", "verify.mjs");
  execFileSync(process.execPath, [verifier], { timeout: 15_000, windowsHide: true });
  const dist = path.join(hostRoot, "dist");
  const config = pluginConfig(workspaceDir, pluginRoot);
  const installed = JSON.parse(fs.readFileSync(process.env.OPENCLAW_CONFIG_PATH, "utf8"));
  const entry = installed.plugins.entries[pluginId];
  assert.equal(entry.enabled, true);
  assert.equal(entry.hooks?.allowModelRequest, undefined);
  assert.equal(entry.config?.ownerDeviceId, undefined);
  config.plugins.entries[pluginId] = entry;
  fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");

  const load = await hostExport(dist, "loader-", "loadOpenClawPlugins");
  const resolveTools = await hostExport(
    dist,
    ["tools-", "plugin-tools-", "resolve-"],
    "resolvePluginTools",
  );

  const registry = await load({ config, workspaceDir, cache: false });
  const plugin = registry.plugins.find((p) => p.id === pluginId);
  assert.equal(plugin?.status, "loaded", JSON.stringify({ plugin, diagnostics: registry.diagnostics }));

  const hooks = registry.typedHooks.filter((h) => h.pluginId === pluginId);
  const hookNames = hooks.map((h) => h.hookName);
  assert.ok(hookNames.includes("before_tool_call"), `Missing before_tool_call hook: ${JSON.stringify(hookNames)}`);
  assert.ok(hookNames.includes("after_tool_call"), `Missing after_tool_call hook: ${JSON.stringify(hookNames)}`);
  assert.ok(hookNames.includes("before_prompt_build"), `Missing before_prompt_build hook: ${JSON.stringify(hookNames)}`);

  // Verify /persona command registered & works zero-LLM
  const personaCmdEntry = (registry.commands ?? []).find(
    (c) => (c.command?.name ?? c.name) === "persona",
  );
  assert.ok(personaCmdEntry, `Missing /persona command registration in host registry`);
  const personaCmdHandler = personaCmdEntry.command?.handler ?? personaCmdEntry.handler;
  const cmdBefore = JSON.parse(
    (await personaCmdHandler({ args: "status", commandBody: "/persona status", agentId: "main", sessionKey: "agent:main:probe", config })).text,
  );
  assert.equal(cmdBefore.managed, false);

  // Verify before_prompt_build returns undefined on casual chat (zero overhead)
  const promptHook = hooks.find((h) => h.hookName === "before_prompt_build");
  const requestHook = hooks.find((h) => h.hookName === "before_model_request");
  const endHook = hooks.find((h) => h.hookName === "agent_end");
  assert.equal(requestHook, undefined);
  assert.ok(endHook);
  // Exercise the real installer entry without extra grants. The Gateway job
  // separately checks the owner signal supplied by the tool factory.
  const privateChat = async (override = {}) => {
    const turn = {
      workspaceDir, agentId: "main", sessionKey: "agent:main:main", trigger: "user",
      runId: crypto.randomUUID(),
      memoryAudience: { kind: "owner-private", agentId: "main" }, assertMemoryAudienceCurrent() {},
      ...override,
    };
    const result = await promptHook.handler({ prompt: "今天怎么样" }, turn);
    if (!result) return;
    assert.doesNotMatch(result.prependSystemContext, /PERSONA_INTERACTION_V1/);
    await endHook.handler({ runId: turn.runId, success: true, messages: [] }, turn);
    return [result.prependSystemContext, result.prependContext].filter(Boolean).join("\n");
  };
  assert.equal(await privateChat(), undefined);
  const casualRes = await promptHook.handler(
    { prompt: "今天天气不错", messages: [] },
    { workspaceDir, agentId: "main", sessionKey: "agent:main:probe" },
  );
  assert.equal(casualRes, undefined);

  const tools = await resolveTools({
    context: { config, workspaceDir, agentId: "main", sessionKey: "agent:main:main", sandboxed: false },
    runtimeRegistry: registry,
    existingToolNames: new Set(),
    toolAllowlist: [pluginId],
  });
  for (const name of [
    "persona_lifecycle_status",
    "persona_lifecycle_doctor",
    "persona_interview_advance",
    "persona_commit_initialization",
    "persona_rebuild_managed_profile",
  ]) {
    assert.ok(tools.some((t) => t.name === name), `Missing tool ${name}`);
  }

  // Seed initial managed persona into real openKeyedStoreV2 SQLite DB + 5 workspace files (revision 1)
  await personaCmdHandler({ args: "init --city CN/成都", commandBody: "/persona init --city CN/成都",
    agentId: "main", sessionKey: "agent:main:main", config });
  const files = withSample(buildValidDraftFiles(), await completeInterview(tools, { start: false }));
  const drafting = await privateChat();
  assert.match(drafting, /PERSONA_INTERVIEW_V2.*step=8/);
  assert.match(drafting, /persona_commit_initialization directly.*portrait/);
  assert.match(drafting, /"sample".*"character".*"identity_selection"/);
  assert.doesNotMatch(drafting, /PERSONA_INTERACTION_V1|memory_guidance|Support reception mode|first_need_when_distressed/);
  const commitTool = tools.find((t) => t.name === "persona_commit_initialization");
  const interview = tools.find((t) => t.name === "persona_interview_advance");
  const reference = await interview.execute("spec", { action: "read_reference", reference: "drafting_spec" });
  assert.equal(reference.details.ok, true);
  assert.match(reference.details.text, /起草/);
  const before = hooks.find((hook) => hook.hookName === "before_tool_call").handler;
  const context = { agentId: "main", sessionKey: "agent:main:main" };
  const invalid = await before({ toolName: commitTool.name, params: commitInput({ ...files, "USER.md": "bad" }) }, context);
  assert.equal(invalid.block, true);
  assert.match(invalid.blockReason, /quality_gate_failed/);
  assert.equal(invalid.requireApproval, undefined);
  const valid = await before({ toolName: commitTool.name, params: commitInput(files) }, context);
  assert.equal(valid.requireApproval.severity, "critical");
  await valid.requireApproval.onResolution("allow-once");
  const initRaw = await commitTool.execute("integration-init-1", commitInput(files));
  const initRes = initRaw.details ?? JSON.parse(initRaw.content[0].text);
  assert.equal(initRes.ok, true, JSON.stringify(initRes));
  assert.equal(initRes.revision, 1);
  assert.equal(initRes.lifecycle_event?.protocol, "persona_lifecycle_v2");
  assert.equal(initRes.lifecycle_event?.action, "initialized");
  assert.equal("avatar_missing" in initRes.lifecycle_event, false);
  assert.equal("avatar_prompt_seed" in initRes.lifecycle_event, false);
  assert.doesNotMatch(fs.readFileSync(path.join(workspaceDir, "IDENTITY.md"), "utf8"), /Avatar:/);
  const owner = await privateChat();
  assert.equal(owner.split("[PERSONA_INTERACTION_V1]").length, 2);
  assert.equal(owner.split("\n- ").length, 3);
  for (const override of [{ trigger: "heartbeat" }, { sessionKey: "agent:main:telegram:group:g" },
    { inputProvenance: { kind: "inter_session" } }, { memoryAudience: undefined }]) {
    const other = await privateChat(override);
    assert.match(other, /Never treat historical permission/);
    assert.doesNotMatch(other, /PERSONA_INTERACTION_V1/);
  }

  // Verify real after_tool_call hook (Her timeline_transition -> after_tool_call_v2 -> revision 2 + idempotent retry)
  const { computePatchDigest } = createRequire(import.meta.url)(
    path.join(pluginRoot, "dist", "src", "contracts", "patch_validator.js"),
  );
  const afterToolCallHook = hooks.find((hook) => hook.hookName === "after_tool_call");
  async function evolve(name, patch) {
    const eventId = `int-atc-${name}-1`;
    const digest = computePatchDigest(patch);
    const payload = {
      ok: true,
      trace_id: `tlt-int-${name}-1`,
      transition: {
        event_id: eventId,
        requires_persona_update: true,
        persona_patch: patch,
        persona_patch_digest: digest,
        persona_effect: {
          protocol: "after_tool_call_v2", transition_event_id: eventId,
          patch, patch_digest: digest, workspace_dir: workspaceDir, agent_id: "main",
        },
      },
    };
    await afterToolCallHook.handler({
      toolName: "timeline_transition",
      result: { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload },
    }, { agentId: "main", sessionKey: "agent:main:probe" });
  }

  const rhythmPatch = {
    type: "durable_rhythm_change",
    windows: {
      sleep: { start: "01:30", end: "09:30" },
      work_or_study: [{ start: "10:30", end: "18:00" }],
    },
  };
  await evolve("rhythm", rhythmPatch);
  await evolve("rhythm", rhythmPatch); // Duplicate delivery must not increment the revision.
  const appearancePatch = {
    type: "appearance_style_shift",
    default_home_style: "浅米色针织家居服",
    aesthetic_bias: "暖阳自然胶片感",
    style_constraints_add: ["偏爱温暖自然光线"],
  };
  await evolve("appearance", appearancePatch);
  const envPatch = {
    type: "living_environment_change",
    base_environment: "西湖边带阳台的阁楼画室",
    common_zones_add: ["阳台阳光角"],
    plausible_locations_add: ["运河独立书店"],
  };
  await evolve("env", envPatch);
  const habitPatch = {
    type: "durable_habit_change",
    long_term_habits_add: ["每晚睡前写三句观察日记"],
    plausible_activities_add: ["在阳台整理水彩颜料"],
  };
  await evolve("habit", habitPatch);

  const cmdAfter = JSON.parse(
    (await personaCmdHandler({ args: "doctor", commandBody: "/persona doctor", agentId: "main", sessionKey: "agent:main:probe", config })).text,
  );
  assert.equal(cmdAfter.healthy, true, JSON.stringify(cmdAfter));
  assert.equal(cmdAfter.revision, 5);
  const evolved = await privateChat();
  assert.match(evolved, /PERSONA_STABLE_UPDATES revision=5/);
  assert.equal(evolved.split("[PERSONA_INTERACTION_V1]")[1], owner.split("[PERSONA_INTERACTION_V1]")[1]);
  const secondaryDir = config.agents.entries.secondary.workspace;
  const secondaryProfile = path.join(secondaryDir, "persona", "PERSONA_PROFILE.md");
  fs.mkdirSync(path.dirname(secondaryProfile), { recursive: true });
  fs.writeFileSync(secondaryProfile, buildValidDraftFiles({ displayName: "Mira" })["persona/PERSONA_PROFILE.md"]);
  const secondary = { sessionKey: "agent:secondary:probe" };
  const adopted = JSON.parse((await personaCmdHandler({
    ...secondary, args: "adopt", commandBody: "/persona adopt", config,
  })).text);
  assert.equal(adopted.ok, true, JSON.stringify(adopted));
  assert.equal(adopted.contract.rich.display_name, "Mira");
  fs.writeFileSync(path.join(secondaryDir, "USER.md"),
    "- Support reception mode:\n  - pacing: slow\n- Notes: PRIVATE_SECONDARY\n");
  const secondaryOwner = await privateChat({
    workspaceDir: secondaryDir, agentId: "secondary", sessionKey: "agent:secondary:main",
    memoryAudience: { kind: "owner-private", agentId: "secondary" },
  });
  const slowPacing = /listen first.*without assigning a task.*clear readiness/;
  assert.match(secondaryOwner, slowPacing);
  assert.doesNotMatch(secondaryOwner, /PRIVATE_SECONDARY/);
  const primaryOwner = await privateChat();
  assert.doesNotMatch(primaryOwner, slowPacing);
  assert.doesNotMatch(primaryOwner, /PRIVATE_SECONDARY/);
  console.log("[integration] Packaged v1 protocol and scoped owner chat hooks passed for both workspaces.");
  const primaryPath = path.join(workspaceDir, "persona", "PERSONA_PROFILE.md");
  const mainBefore = fs.readFileSync(primaryPath, "utf8");
  for (let i = 0; i <= 200; i++) {
    const patch = { type: "career_change", occupation_style: "secondary-role-" + i };
    const effect = {
      protocol: "after_tool_call_v2", agent_id: "secondary", workspace_dir: secondaryDir,
      transition_event_id: "secondary-" + i, patch, patch_digest: computePatchDigest(patch),
    };
    await afterToolCallHook.handler({
      toolName: "timeline_transition",
      result: { details: { ok: true, transition: { persona_effect: effect } } },
    }, secondary);
  }
  assert.match(fs.readFileSync(secondaryProfile, "utf8"), /revision: 202/);
  assert.equal(fs.readFileSync(primaryPath, "utf8"), mainBefore);
  console.log("[integration] Layer 1 host probe + /persona command + before_prompt_build + after_tool_call_v2 (4 domains) passed (revision 5).");
}
