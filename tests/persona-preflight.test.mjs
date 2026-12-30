import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { commitInput, completeInterview, withSample } from "./helpers/interview.mjs";
import { buildValidDraftFiles } from "./helpers/persona-draft-fixture.mjs";

test("Step 8 delivers the actual templates in-turn and limits reference reads to bundled assets", async (t) => {
  const { boot, workspaceDir, ctx } = fixture(t);
  const app = boot();
  const advance = (args) => app.execute("persona_interview_advance", args);
  const read = (reference, page) => advance({ action: "read_reference", reference, page });
  assert.equal((await read("soul_template")).code, "interview_not_ready");
  assert.equal((await read("initialization_flow")).code, "interview_not_ready");
  await advance({ action: "start" });
  assert.match((await read("initialization_flow")).text, /Step 1/);
  assert.equal((await read("drafting_spec")).code, "interview_not_ready");
  const responses = t.mock.method(app.tools.find((tool) => tool.name === "persona_interview_advance"), "execute");
  await completeInterview(app.tools, { start: false });
  const last = await responses.mock.calls.at(-1).result;
  const { drafting } = last.details;
  assert.deepEqual(drafting.sample, last.details.state.sample);
  assert.match(drafting.memory_contract.join("\n"), /## 4\. Stable Shared Context/);
  assert.match(drafting.user, /- Timezone: *\n|- Timezone: *$/);
  assert.match(drafting.user, /- first_need_when_distressed: emotion_first/);
  assert.equal(drafting.interaction_guidance.length, 5);
  const injected = await app.hooks.get("before_prompt_build")({ prompt: "continue" }, ctx);
  assert.match(injected.prependSystemContext, /persona_commit_initialization/);
  assert.match(injected.prependSystemContext, /5-Stage Derivation Pipeline/);
  assert.doesNotMatch(injected.prependSystemContext, /\$\{persona_origin_paragraph\}/);
  assert.doesNotMatch(injected.prependSystemContext, /PERSONA_INTERACTION_V1/);
  assert.match(drafting.submit.join("\n"), /profile, projections/);
  assert.match(drafting.submit.join("\n"), /persona_commit_initialization/);
  assert.ok((await read("soul_template")).text.startsWith(drafting.soul_template));
  assert.match(drafting.memory_contract.join("\n"), /Never claim blanket user authorization/);
  for (const ref of ["human_mbti", "persona_mbti"]) {
    assert.ok((await read(ref)).text.includes(last.details.state[ref]));
  }
  for (const [ref, path] of [["drafting_spec", "protocols/drafting-spec"], ["template_pack", "runtime-context/template-pack"]]) {
    const first = await read(ref);
    let whole = first.text;
    for (let i = 2; i <= first.pages; i++) whole += (await read(ref, i)).text;
    assert.equal(whole, fs.readFileSync(new URL("../references/" + path + ".md", import.meta.url), "utf8"));
    assert.equal((await read(ref, first.pages + 1)).code, "invalid_page");
  }
  for (const key of ["../USER.md", "__proto__", "constructor", null]) {
    assert.equal((await read(key)).code, "invalid_reference");
  }
  const other = app.factory({ ...ctx, workspaceDir: workspaceDir + "-other" });
  const foreign = other.find((tool) => tool.name === "persona_interview_advance");
  assert.equal((await foreign.execute("ref", { action: "read_reference", reference: "soul_template" })).details.ok, false);
});

test("preflight and direct write hooks reject bad drafts without approval, only the final draft prompts", async (t) => {
  const { boot, ctx, workspaceDir, stores, file } = fixture(t);
  const app = boot();
  const hook = app.hooks.get("before_tool_call");
  const toolName = "persona_rebuild_managed_profile";
  const check = (draft) => app.execute("persona_interview_advance", { action: "preflight", draft });
  const original = buildValidDraftFiles();
  fs.writeFileSync(file("SOUL.md"), "old");
  assert.equal((await check(commitInput(original))).code, "interview_not_ready");
  const files = withSample(original, await completeInterview(app.tools, { mode: "rebuild" }));
  const draft = commitInput(files);
  const before = await stores.interviewStore.entries();
  for (const [target, text, error] of [
    ["SOUL.md", "bad template", /Base Directives/],
    ["USER.md", files["USER.md"].replace("- Timezone:", "- Timezone: Asia/Shanghai"), /Timezone conflicts/],
    ["USER.md", files["USER.md"].replace("closeness_preference: respectful", "closeness_preference: reserved"), /closeness_preference conflicts/],
    ["USER.md", files["USER.md"].replace("closeness_preference: respectful", "closeness_preference: reserved\n  - closeness_preference: respectful"), /duplicate_field/],
    ["USER.md", files["USER.md"].replace("closeness_preference: respectful", "version: 2\n  - closeness_preference: respectful"), /invalid_version/],
    ["USER.md", files["USER.md"].replace("  - closeness_preference: respectful\n", ""), /closeness_preference conflicts/],
    ["USER.md", files["USER.md"].replace("closeness_preference: respectful", "CLOSENESS_PREFERENCE: RESPECTFUL"), /noncanonical/],
  ]) {
    const params = commitInput({ ...files, [target]: text });
    const result = await check(params);
    assert.equal(result.code, "quality_gate_failed");
    assert.match(result.errors.join(), error);
    const rejected = await hook({ toolName, params }, ctx);
    assert.equal(rejected.block, true);
    assert.equal(rejected.requireApproval, undefined);
    assert.match(rejected.blockReason, error);
  }
  fs.writeFileSync(file("SOUL.md"), files["SOUL.md"]);
  assert.match((await check(draft)).errors.join(), /freshness audit/);
  fs.writeFileSync(file("SOUL.md"), "old");
  assert.deepEqual(await check(draft), { ok: true, warnings: [], preflight: true, written: false, interview_active: true });
  assert.deepEqual(await stores.interviewStore.entries(), before);
  assert.deepEqual(await stores.lifecycleStore.entries(), []);
  const ask = () => hook({ toolName, params: draft }, ctx);
  const other = boot();
  const results = await Promise.all([ask(), other.hooks.get("before_tool_call")({ toolName, params: draft }, ctx)]);
  assert.equal(results.filter((x) => x.block).length, 1);
  const approvals = results.filter((x) => x.requireApproval);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].requireApproval.severity, "critical");
  await approvals[0].requireApproval.onResolution("allow-once");
  fs.writeFileSync(file("USER.md"), "appeared during approval");
  assert.equal((await app.submit(files, true)).code, "overwrite_confirmation_required");
  assert.equal((await ask()).block, true);
  assert.equal(await app.lifecycleService.getRecord(workspaceDir), undefined);
  assert.equal(fs.readFileSync(file("SOUL.md"), "utf8"), "old");
});

test("aborted, denied and expired approvals close without losing answers or poisoning a subsequent request", async (t) => {
  const { boot, ctx, workspaceDir } = fixture(t);
  const app = boot();
  const stateAtDraw = await completeInterview(app.tools);
  const ask = () => app.hooks.get("before_tool_call")({
    toolName: "persona_commit_initialization", params: commitInput(withSample(buildValidDraftFiles(), stateAtDraw)),
  }, ctx);
  const first = (await ask()).requireApproval;
  assert.equal((await app.cmd("status")).active_interview.approval, "pending");
  await first.onResolution("cancelled");
  const loaded = boot();
  assert.equal((await loaded.cmd("status")).active_interview.approval, "cancelled");
  assert.equal((await loaded.cmd("doctor")).approval, "cancelled");
  const prompt = await loaded.hooks.get("before_prompt_build")({ prompt: "进度" }, ctx);
  assert.match(prompt.prependSystemContext, /cancelled.*closed/);
  for (const decision of ["deny", "timeout"]) {
    const next = (await ask()).requireApproval;
    await first.onResolution("allow-once");
    assert.equal((await app.cmd("status")).active_interview.approval, "pending");
    await next.onResolution(decision);
    assert.equal((await app.cmd("status")).active_interview.approval, decision);
  }
  const last = (await ask()).requireApproval;
  await app.execute("persona_interview_advance", { action: "start" });
  await last.onResolution("cancelled");
  assert.equal((await app.cmd("status")).active_interview.approval, null);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
});

test("legacy interview needs explicit rebinding and fresh consent, keeps answers across hot replacement", async (t) => {
  const { boot, ctx, stores, file } = fixture(t);
  const app = boot();
  const state = await completeInterview(app.tools);
  delete state.workspace_key;
  delete state.interview_id;
  state.step = 6;
  delete state.support_reception_mode.first_need_when_distressed;
  await stores.interviewStore.register("interview:" + ctx.sessionKey, state);
  fs.writeFileSync(file("USER.md"), "old");
  const loaded = boot();
  const advance = (args) => loaded.execute("persona_interview_advance", args);
  for (const action of ["status", "start", "confirm_overwrite"]) {
    const result = await advance({ action, confirmed: true, restart: true });
    assert.equal(result.ok, false);
    assert.match(result.message, /persona resume/);
    assert.equal(result.state, undefined);
  }
  assert.equal((await loaded.cmd("resume")).code, "overwrite_confirmation_required");
  assert.deepEqual(await stores.interviewStore.lookup("interview:" + ctx.sessionKey), state);
  assert.deepEqual(await loaded.cmd("resume --confirm-overwrite"), { ok: true, mode: "rebuild", step: 6 });
  const resumed = (await advance({ action: "status" })).state;
  assert.ok(resumed.workspace_key && resumed.interview_id);
  assert.equal(resumed.persona_name, "Iris");
  assert.equal((await advance({
    action: "set_support_mode", support_field: "first_need_when_distressed", support_value: "mixed",
  })).state.step, 7);
  assert.equal((await loaded.cmd("resume --confirm-overwrite")).ok, false);
});

test("a lost resolution callback expires, a late callback cannot recreate a finished interview", async (t) => {
  const { boot, ctx, stores } = fixture(t);
  const app = boot();
  const stateAtDraw = await completeInterview(app.tools);
  const ask = () => app.hooks.get("before_tool_call")({
    toolName: "persona_commit_initialization", params: commitInput(withSample(buildValidDraftFiles(), stateAtDraw)),
  }, ctx);
  const first = (await ask()).requireApproval;
  const key = "interview:" + ctx.sessionKey;
  const state = await stores.interviewStore.lookup(key);
  state.approval.expires_at = Date.now() - 1;
  await stores.interviewStore.register(key, state);
  assert.equal((await app.cmd("status")).active_interview.approval, "timeout");
  const retry = (await ask()).requireApproval;
  await retry.onResolution("allow-once");
  assert.equal((await app.submit()).ok, true);
  await first.onResolution("cancelled");
  assert.equal(await stores.interviewStore.lookup(key), undefined);
});

test("preflight never calls optional model review and fails closed on unavailable storage", async (t) => {
  const { boot, ctx, stores } = fixture(t);
  const complete = t.mock.fn(async () => ({ text: '{"pass":false,"issues":["revision needed"]}' }));
  const app = boot({ api: { pluginConfig: { enableLlmQualityReview: true }, runtime: { llm: { complete } } } });
  const stateAtDraw = await completeInterview(app.tools);
  const draft = commitInput(withSample(buildValidDraftFiles(), stateAtDraw));
  const attempt = { toolName: "persona_commit_initialization", params: draft };
  assert.equal((await app.execute("persona_interview_advance", { action: "preflight", draft })).ok, true);
  const request = await app.hooks.get("before_tool_call")(attempt, ctx);
  assert.equal(complete.mock.callCount(), 0);
  await request.requireApproval.onResolution("allow-once");
  assert.equal((await app.submit()).code, "quality_gate_failed");
  assert.equal(complete.mock.callCount(), 1);
  t.mock.method(stores.interviewStore, "observe", async () => { throw new Error("unavailable"); });
  const result = await app.hooks.get("before_tool_call")(attempt, ctx);
  assert.equal(result.block, true);
  assert.equal(result.requireApproval, undefined);
});

const PYTHON_KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break",
  "class", "continue", "def", "del", "elif", "else", "except", "finally", "for",
  "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not",
  "or", "pass", "raise", "return", "try", "while", "with", "yield",
]);

function collectPropertyKeys(schema, trail = "$", out = []) {
  if (!schema || typeof schema !== "object") return out;
  if (schema.properties && typeof schema.properties === "object") {
    for (const [key, child] of Object.entries(schema.properties)) {
      out.push({ key, path: `${trail}.${key}` });
      collectPropertyKeys(child, `${trail}.${key}`, out);
    }
  }
  if (schema.items) collectPropertyKeys(schema.items, `${trail}[]`, out);
  for (const composite of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[composite])) {
      schema[composite].forEach((child, index) => collectPropertyKeys(child, `${trail}.${composite}[${index}]`, out));
    }
  }
  return out;
}

test("all registered persona tool schemas use identifier-safe keys and reject dotted or dot-split projections", async (t) => {
  const { boot } = fixture(t);
  const app = boot();
  const checkedTools = new Set();
  for (const tool of app.tools) {
    checkedTools.add(tool.name);
    const entries = collectPropertyKeys(tool.parameters, tool.name);
    if (["persona_interview_advance", "persona_commit_initialization", "persona_rebuild_managed_profile"].includes(tool.name)) {
      assert.ok(entries.length > 0, `${tool.name} should declare parameter properties`);
    }
    for (const { key, path } of entries) {
      assert.match(key, /^[a-z][a-z0-9_]*$/, `Unsafe tool schema key ${path}`);
      assert.equal(PYTHON_KEYWORDS.has(key), false, `Python keyword in tool schema ${path}`);
    }
  }
  for (const requiredTool of ["persona_interview_advance", "persona_commit_initialization", "persona_rebuild_managed_profile"]) {
    assert.ok(checkedTools.has(requiredTool), `Missing expected tool ${requiredTool}`);
  }

  const state = await completeInterview(app.tools);
  const files = withSample(buildValidDraftFiles(), state);
  const validDraft = commitInput(files);
  assert.equal((await app.execute("persona_interview_advance", { action: "preflight", draft: validDraft })).ok, true);

  const dotted = {
    profile: files["persona/PERSONA_PROFILE.md"],
    projections: {
      "SOUL.md": files["SOUL.md"],
      "MEMORY.md": files["MEMORY.md"],
      "IDENTITY.md": files["IDENTITY.md"],
      "USER.md": files["USER.md"],
    },
  };
  const dottedRes = await app.execute("persona_interview_advance", { action: "preflight", draft: dotted });
  assert.equal(dottedRes.ok, false);
  assert.equal(dottedRes.code, "quality_gate_failed");

  const split = {
    profile: files["persona/PERSONA_PROFILE.md"],
    projections: {
      SOUL: { md: files["SOUL.md"] },
      MEMORY: { md: files["MEMORY.md"] },
      IDENTITY: { md: files["IDENTITY.md"] },
      USER: { md: files["USER.md"] },
    },
  };
  const splitRes = await app.execute("persona_interview_advance", { action: "preflight", draft: split });
  assert.equal(splitRes.ok, false);
  assert.equal(splitRes.code, "quality_gate_failed");
});

test("Step 8 directives carry complete PERSONA_PROFILE contract, motif placement, banned labels, and direct commit rules", async (t) => {
  const { boot, ctx } = fixture(t);
  const app = boot();
  const state = await completeInterview(app.tools);
  const injected = await app.hooks.get("before_prompt_build")({ prompt: "确认" }, ctx);
  const text = injected.prependSystemContext;

  assert.match(text, /# PERSONA_PROFILE/);
  assert.match(text, /persona_id/);
  assert.match(text, /primary_language \(use "中文", matching IDENTITY\.md Language\)/);
  assert.match(text, /Language: 中文 \(matching PERSONA_PROFILE\.md primary_language\)/);
  assert.match(text, /world_rhythm_constraints/);
  assert.match(text, /base_environment \(describe the stable physical space.*without hardcoding a single time-of-day cue/);
  assert.match(text, /default_home_style \(a single coherent, all-season or layered everyday homewear outfit; NEVER bare summer-only/);
  assert.match(text, /occupation_style/);
  assert.match(text, /aesthetic_bias/);
  assert.match(text, /plausible_activities/);
  assert.match(text, /companion, friend, mentor, assistant/);
  assert.match(text, /projections: \{ soul, memory, identity, user \}/);
  assert.match(text, /read_reference/);
  assert.match(text, /Never invoke via exec\/scripts, never write workspace files directly/);
  assert.doesNotMatch(text, /\$\{persona_origin_paragraph\}/);
  assert.doesNotMatch(text, /PERSONA_INTERACTION_V1/);
  if (state.sample?.occupation) {
    assert.ok(text.includes(state.sample.occupation), "Step 8 directives should embed locked sample occupation");
  }
});
