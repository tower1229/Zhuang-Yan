import { fixture } from "./helpers/runtime-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { buildValidDraftFiles, buildLegacyV120ProfileFixture } from "./helpers/persona-draft-fixture.mjs";
import { commitInput, completeInterview, withSample } from "./helpers/interview.mjs";

const require = createRequire(import.meta.url);
const { computePatchDigest } = require("../dist/src/contracts/patch_validator.js");

function blockRename(t, target) {
  const rename = fs.renameSync;
  return t.mock.method(fs, "renameSync", (src, dest) => {
    if (dest === target) throw new Error("simulated disk full");
    return rename(src, dest);
  });
}

test("unavailable retained storage cannot silently switch to memory or write files", async (t) => {
  const { boot, stores, workspaceDir } = fixture(t);
  for (const state of [{}, { openKeyedStoreV2() { throw new Error("offline"); } }]) {
    const app = boot({ api: { runtime: { state } }, stores: { interviewStore: stores.interviewStore } });
    const report = await app.cmd("doctor");
    assert.equal(report.healthy, false);
    assert.equal(report.code, "persona_storage_unavailable");
    await assert.rejects(completeInterview(app.tools), /persona_storage_unavailable/);
    assert.equal((await app.submit()).code, "interview_not_ready");
    assert.deepEqual(fs.readdirSync(workspaceDir), []);
  }
  const missingInterview = boot({ stores: { lifecycleStore: stores.lifecycleStore } });
  assert.equal((await missingInterview.cmd("doctor")).code, "persona_storage_unavailable");
  assert.equal((await missingInterview.execute("persona_lifecycle_doctor", {})).healthy, false);
  await assert.rejects(missingInterview.execute("persona_interview_advance", { action: "start" }), /persona_storage_unavailable/);
});

test("failed snapshot staging leaves no managed record, retry uses the same interview", async (t) => {
  const { boot, stores, workspaceDir } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  const fail = t.mock.method(stores.lifecycleStore, "register", async (key) => {
    assert.match(key, /^snapshot:/);
    throw new Error("snapshot refused");
  });
  await assert.rejects(app.submit(), /snapshot refused/);
  assert.equal(await app.lifecycleService.getRecord(workspaceDir), undefined);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
  fail.mock.restore();
  const result = await boot().submit();
  assert.equal(result.ok, true);
  assert.equal(result.revision, 1);
});

test("restart resumes exactly the incomplete targets and keeps later edits intact", async (t) => {
  const { boot, workspaceDir, file, ctx } = fixture(t);
  const app = boot();
  const other = { ...ctx, sessionKey: "agent:main:different-session" };
  const otherTools = app.factory(other);
  await completeInterview(otherTools);
  await completeInterview(app.tools);
  const fault = blockRename(t, file("USER.md"));
  const result = await app.submit();
  assert.equal(result.ok, false);
  assert.equal(result.code, "projection_pending");
  assert.equal(result.lifecycle_event, undefined);
  assert.deepEqual(result.synced_files, ["persona/PERSONA_PROFILE.md", "SOUL.md", "MEMORY.md"]);
  assert.equal((await app.cmd("doctor")).healthy, false);
  assert.equal((await app.cmd("export --sync")).ok, false);
  assert.equal((await app.rpcHandlers.handleEffectPrepare({
    transition_event_id: "no-partial", patch: { type: "relocation", city: "杭州" },
  })).reason, "projection_pending");
  fault.mock.restore();
  fs.appendFileSync(file("MEMORY.md"), "\nprivate edit\n");
  fs.writeFileSync(file("IDENTITY.md"), "- Avatar: local.png\n");
  const restarted = boot();
  const recovered = await restarted.cmd("recover", other);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.revision, 1);
  assert.deepEqual(recovered.written_files, ["USER.md", "IDENTITY.md"]);
  assert.match(fs.readFileSync(file("MEMORY.md"), "utf8"), /private edit/);
  assert.match(fs.readFileSync(file("IDENTITY.md"), "utf8"), /Avatar: local.png/);
  const record = await restarted.lifecycleService.getRecord(workspaceDir);
  assert.equal(record.pending_initialization, undefined);
  assert.equal(record.projection_recovery.last_projection_error, undefined);
  assert.equal((await restarted.cmd("doctor")).healthy, true);
  assert.deepEqual((await restarted.cmd("recover")).synced_files, []);
  assert.equal((await restarted.cmd("status")).active_interview, null);
  assert.equal((await restarted.cmd("status", other)).active_interview.step, 8);
  assert.equal(JSON.stringify(recovered).includes(ctx.sessionKey), false);
});

test("interview cleanup errors do not hide a completed lifecycle event", async (t) => {
  const { boot, stores } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  t.mock.method(stores.interviewStore, "delete", async () => { throw new Error("offline"); });
  const result = await app.submit();
  assert.equal(result.ok, true);
  assert.equal(result.lifecycle_event.action, "initialized");
  assert.match(result.interview_cleanup_warning, /cleanup failed/);
  assert.equal((await app.cmd("status")).revision, 1);
});

test("failed projection checkpoints keep a resumable plan without exposing external identity data", async (t) => {
  const { boot, file, stores, workspaceDir } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  const files = buildValidDraftFiles();
  files["IDENTITY.md"] += "- Avatar: never-retain.png\n";
  const apply = stores.lifecycleStore.compareAndApply;
  const fault = t.mock.method(stores.lifecycleStore, "compareAndApply", async (key, comparison, intent) => {
    if (intent.value?.projection_recovery.profile_synced_revision || intent.value?.projection_recovery.last_projection_error) {
      throw new Error("checkpoint unavailable");
    }
    return apply(key, comparison, intent);
  });
  const result = await app.submit(files);
  assert.equal(result.code, "projection_pending");
  assert.match(result.projection_warning, /checkpoint unavailable/);
  assert.equal(JSON.stringify(await stores.lifecycleStore.entries()).includes("never-retain.png"), false);
  assert.equal((await app.lifecycleService.getRecord(workspaceDir)).pending_initialization.remaining.length, 5);
  fault.mock.restore();
  const retry = await boot().submit();
  assert.equal(retry.ok, true);
  assert.equal(retry.revision, 1);
  assert.doesNotMatch(fs.readFileSync(file("IDENTITY.md"), "utf8"), /Avatar/);
});

test("recovery retries a failed explicit export even at an already synced revision", async (t) => {
  const { boot, file } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  assert.equal((await app.submit()).ok, true);
  const profile = file("persona/PERSONA_PROFILE.md");
  fs.writeFileSync(profile, "stale");
  const fault = blockRename(t, profile);
  assert.equal((await app.cmd("export --sync")).ok, false);
  assert.equal((await app.cmd("doctor")).healthy, false);
  fault.mock.restore();
  assert.deepEqual((await app.cmd("recover")).synced_files, ["persona/PERSONA_PROFILE.md"]);
  assert.match(fs.readFileSync(profile, "utf8"), /revision: 1/);
  assert.equal((await app.cmd("doctor")).healthy, true);
});

for (const target of ["persona/PERSONA_PROFILE.md", "SOUL.md", "MEMORY.md", "USER.md", "IDENTITY.md"]) {
  test(`recovery preserves user changes to pending ${target}`, async (t) => {
    const { boot, file } = fixture(t);
    const app = boot();
    await completeInterview(app.tools);
    const fault = blockRename(t, file(target));
    assert.equal((await app.submit()).code, "projection_pending");
    fault.mock.restore();
    fs.writeFileSync(file(target), "- Name: user text");
    const recovery = await app.cmd("recover");
    assert.equal(recovery.ok, false);
    assert.match(recovery.projection_warning, /changed since approval/);
    assert.equal(fs.readFileSync(file(target), "utf8"), "- Name: user text");
    fs.unlinkSync(file(target));
    const retry = await boot().submit();
    assert.equal(retry.ok, true);
    assert.equal(retry.revision, 1);
    assert.equal(retry.lifecycle_event.action, "initialized");
  });
}

test("recovery does not clear a newer interview in the original session", async (t) => {
  const { boot, file } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  const fault = blockRename(t, file("SOUL.md"));
  assert.equal((await app.submit()).code, "projection_pending");
  fault.mock.restore();
  const next = await app.execute("persona_interview_advance", { action: "start" });
  assert.equal(next.state.step, 0);
  assert.equal((await app.cmd("recover")).ok, true);
  const current = await app.execute("persona_interview_advance", { action: "status" });
  assert.equal(current.state.interview_id, next.state.interview_id);
});

test("relocation replay heals only unsynced files without reverting subsequent evolution", async (t) => {
  const { boot, workspaceDir, file } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  assert.equal((await app.submit()).ok, true);
  const patch = { type: "relocation", city: "京都", country: "日本", timezone: "Asia/Tokyo" };
  const change = { workspaceDir, transitionEventId: "move", patch, patchDigest: computePatchDigest(patch) };
  const fault = blockRename(t, file("IDENTITY.md"));
  const failed = await app.lifecycleService.applyDirectEffectAndSync(change);
  assert.equal(failed.revision, 2);
  assert.match(failed.projection_warning, /disk full/);
  assert.deepEqual(failed.synced_files, ["persona/PERSONA_PROFILE.md"]);
  assert.equal((await app.cmd("export --sync")).ok, false);
  const career = { type: "career_change", occupation_style: "artist" };
  const next = await app.lifecycleService.applyDirectEffectAndSync({
    workspaceDir, transitionEventId: "career", patch: career, patchDigest: computePatchDigest(career),
  });
  assert.equal(next.revision, 3);
  const doctor = await app.cmd("doctor");
  assert.equal(doctor.healthy, false);
  assert.equal(doctor.projection_recovery.profile_synced_revision, 3);
  assert.equal(doctor.projection_recovery.identity_synced_revision, 1);
  assert.match(doctor.projection_recovery.last_projection_error, /disk full/);
  fault.mock.restore();
  fs.appendFileSync(file("IDENTITY.md"), "Avatar: my.png\n");
  const restarted = boot();
  const retry = await restarted.lifecycleService.applyDirectEffectAndSync(change);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.revision, 2);
  assert.equal(retry.current_revision, 3);
  assert.equal(retry.current_updated_at, next.updated_at);
  assert.equal(retry.contract.identity.occupation_style, "artist");
  assert.deepEqual(retry.synced_files, ["IDENTITY.md"]);
  assert.match(fs.readFileSync(file("IDENTITY.md"), "utf8"), /City: 京都/);
  assert.match(fs.readFileSync(file("IDENTITY.md"), "utf8"), /Avatar: my.png/);
  assert.match(fs.readFileSync(file("persona/PERSONA_PROFILE.md"), "utf8"), /occupation_style: artist/);
  assert.equal((await restarted.cmd("doctor")).healthy, true);
  assert.equal((await restarted.cmd("status")).revision, 3);
});

test("a missing identity file during RPC relocation requires recovery and keeps the user avatar", async (t) => {
  const { boot, file } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  assert.equal((await app.submit()).ok, true);
  const identity = file("IDENTITY.md");
  fs.appendFileSync(identity, "- Avatar: my-local-file.png\n");
  const transition_event_id = "rpc-move";
  const prepared = await app.rpcHandlers.handleEffectPrepare({
    transition_event_id, patch: { type: "relocation", city: "合肥" },
  });
  const commit = { transition_event_id, receipt_id: prepared.receipt_id, patch_digest: prepared.patch_digest };
  fs.renameSync(identity, file("original.md"));
  const result = await app.rpcHandlers.handleEffectCommit(commit);
  assert.match(result.projection_warning, /IDENTITY.md is missing/);
  assert.deepEqual(result.synced_files, ["persona/PERSONA_PROFILE.md"]);
  assert.equal(fs.existsSync(identity), false);
  assert.equal((await app.cmd("doctor")).healthy, false);
  fs.renameSync(file("original.md"), identity);
  const retried = await boot().rpcHandlers.handleEffectCommit(commit);
  assert.equal(retried.idempotent, true);
  assert.equal(retried.revision, 2);
  assert.deepEqual(retried.synced_files, ["IDENTITY.md"]);
  assert.match(fs.readFileSync(identity, "utf8"), /City: 合肥/);
  assert.match(fs.readFileSync(identity, "utf8"), /Avatar: my-local-file.png/);
  assert.equal((await app.cmd("doctor")).healthy, true);
});

test("a second Agent adopts and exports only its own workspace, including session-key routing", async (t) => {
  const { boot, workspaceDir, file } = fixture(t);
  const other = file("other");
  fs.mkdirSync(path.join(other, "persona"), { recursive: true });
  fs.mkdirSync(file("persona"));
  const mainProfile = file("persona/PERSONA_PROFILE.md");
  fs.writeFileSync(mainProfile, "main only");
  const otherProfile = path.join(other, "persona", "PERSONA_PROFILE.md");
  fs.writeFileSync(otherProfile, buildLegacyV120ProfileFixture());
  const app = boot({ api: { runtime: { agent: {
    resolveAgentWorkspaceDir: (_, agent) => agent === "alice" ? other : workspaceDir,
  } } } });
  const alice = { sessionKey: "agent:alice:work" };
  assert.equal((await app.cmd("adopt", alice)).ok, true);
  assert.equal((await app.cmd("status", alice)).managed, true);
  assert.equal((await app.cmd("status")).managed, false);
  assert.equal((await app.cmd("export --sync", alice)).ok, true);
  assert.match(fs.readFileSync(otherProfile, "utf8"), /revision: 1/);
  assert.equal(fs.readFileSync(mainProfile, "utf8"), "main only");
  await assert.rejects(app.rpcHandlers.handleContractGet({ agentId: "alice", workspaceDir }), /workspace_mismatch/);
  const patch = { type: "relocation", city: "wrong" };
  await app.hooks.get("after_tool_call")({
    toolName: "timeline_transition",
    result: { ok: true, transition: { persona_effect: {
      protocol: "after_tool_call_v2", patch, patch_digest: computePatchDigest(patch),
      transition_event_id: "other", workspace_dir: other, agent_id: "alice",
    } } },
  }, { agentId: "main" });
  assert.equal((await app.cmd("status", alice)).revision, 1);
});

test("Gateway rejects invalid scope claims and reports retained-store failures to clients", async (t) => {
  const { boot, file, stores } = fixture(t);
  const methods = new Map();
  const api = { registerGatewayMethod(name, handler) { methods.set(name, handler); } };
  boot({ api });
  async function invoke(name, params) {
    const responses = [];
    await methods.get(name)({ params, respond: (...args) => responses.push(args) });
    assert.equal(responses.length, 1);
    return responses[0];
  }
  assert.equal((await invoke("persona.contract.get"))[0], true);
  for (const name of methods.keys()) {
    for (const input of [[], { workspaceDir: 0 }, { agentId: "" }, { workspaceDir: file("unbound") }]) {
      const [ok, , error] = await invoke(name, input);
      assert.equal(ok, false);
      assert.equal(error.code, "INVALID_REQUEST");
    }
  }
  boot({ api, stores: { interviewStore: stores.interviewStore } });
  assert.equal((await invoke("persona.contract.get"))[2].code, "UNAVAILABLE");
});

test("interview blocks out-of-order actions, mismatched workspace and mode, unconfirmed or stale overwrites", async (t) => {
  const { boot, workspaceDir, file, ctx } = fixture(t);
  const app = boot();
  const advance = (input) => app.execute("persona_interview_advance", input);
  assert.equal((await app.submit()).code, "interview_not_ready");
  fs.writeFileSync(file("SOUL.md"), "original");
  await advance({ action: "start" });
  assert.equal((await app.submit(undefined, true)).code, "interview_not_ready");
  assert.equal((await advance({ action: "confirm_overwrite", confirmed: "false" })).ok, false);
  assert.equal((await advance({ action: "set_gender", gender: "Female" })).ok, false);
  await advance({ action: "confirm_overwrite", confirmed: true });
  for (const input of [
    { action: "set_human_mbti", human_mbti: "ABCD" },
    { action: "set_gender", gender: "Female" },
    { action: "set_age", persona_age: 24 },
    { action: "set_user_facts", user_facts: { pronouns_asked: true } },
    { action: "set_support_mode", support_field: "pacing", support_value: "medium" },
  ]) {
    assert.equal((await advance(input)).ok, false);
  }
  assert.equal((await advance({ action: "status" })).state.step, 1);
  await completeInterview(app.tools, { mode: "rebuild", start: false });
  assert.equal((await app.submit()).code, "interview_not_ready");
  const other = app.factory({ ...ctx, workspaceDir: file("other") });
  for (const action of ["status", "cancel"]) {
    const scoped = await other.find((tool) => tool.name === "persona_interview_advance").execute("foreign", { action });
    assert.equal(scoped.details.ok, false);
    assert.equal(scoped.details.state, undefined);
  }
  const wrong = await other.find((tool) => tool.name === "persona_rebuild_managed_profile")
    .execute("wrong", commitInput(buildValidDraftFiles()));
  assert.equal(wrong.details.code, "interview_not_ready");
  assert.equal((await advance({ action: "set_name", persona_name: "changed" })).ok, false);
  fs.writeFileSync(file("USER.md"), "new file since confirmation");
  const read = fs.readFileSync;
  const checkRead = t.mock.method(fs, "readFileSync", (name, ...args) => {
    assert.notEqual(name, file("SOUL.md"), "Check the overwrite scope before reading old drafts");
    return read(name, ...args);
  });
  assert.equal((await app.submit(undefined, true)).code, "overwrite_confirmation_required");
  checkRead.mock.restore();
  assert.equal(fs.readFileSync(file("SOUL.md"), "utf8"), "original");
  assert.equal(fs.readFileSync(file("USER.md"), "utf8"), "new file since confirmation");
  assert.equal(await app.lifecycleService.getRecord(workspaceDir), undefined);
});

test("locked interview facts cannot be replaced even by mutually consistent files", async (t) => {
  const { boot, workspaceDir } = fixture(t);
  const app = boot();
  const chosen = await completeInterview(app.tools);
  for (const override of [
    { age: 30 }, { displayName: "Wrong" }, { mbti: "ENTJ" }, { closenessPreference: "proactive" },
    { user: "forged" },
  ]) {
    const files = withSample(buildValidDraftFiles(override), chosen);
    if (override.user) files["USER.md"] = files["USER.md"].replace("Pronouns:", "Pronouns: they/them");
    const result = await app.execute("persona_commit_initialization", commitInput(files));
    assert.equal(result.ok, false);
    assert.match(result.errors.join(" "), /conflicts with (the interview|PERSONA_PROFILE)/);
  }
  assert.equal(await app.lifecycleService.getRecord(workspaceDir), undefined);
  assert.equal((await app.submit()).ok, true);
  assert.equal((await app.submit()).code, "interview_not_ready");
});

test("transient Windows file locks yield to the host and checkpoint only the successful write", async (t) => {
  const { boot, file, workspaceDir } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  const rename = fs.renameSync;
  let attempts = 0;
  let yielded = false;
  const codes = ["EBUSY", "EPERM", "EACCES"];
  t.mock.method(fs, "renameSync", (source, target) => {
    if (target === file("USER.md")) {
      const code = codes[attempts++];
      if (code) {
        queueMicrotask(() => { yielded = true; });
        throw Object.assign(new Error("busy"), { code });
      }
      assert.equal(yielded, true);
    }
    return rename(source, target);
  });
  const result = await app.submit();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(attempts, 4);
  assert.equal(result.written_files.filter((target) => target === "USER.md").length, 1);
  assert.equal(fs.readdirSync(workspaceDir).some((name) => name.endsWith(".tmp")), false);
});

test("exhausted lock retries leave a recoverable checkpoint and no staged file", async (t) => {
  const { boot, file, workspaceDir } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  const rename = fs.renameSync;
  let attempts = 0;
  const fault = t.mock.method(fs, "renameSync", (source, target) => {
    if (target === file("IDENTITY.md")) {
      attempts++;
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    }
    return rename(source, target);
  });
  assert.equal((await app.submit()).code, "projection_pending");
  assert.equal(attempts, 4);
  assert.equal(fs.readdirSync(workspaceDir).some((name) => name.endsWith(".tmp")), false);
  fault.mock.restore();
  const recovered = await app.cmd("recover");
  assert.equal(recovered.ok, true);
  assert.equal(recovered.revision, 1);
  assert.deepEqual(recovered.written_files, ["IDENTITY.md"]);
});

test("model rejection stops initialization before storage, a malformed retry reports degradation", async (t) => {
  const { boot, workspaceDir, stores } = fixture(t);
  let response = '{"pass":false,"issues":[]}';
  const app = boot({ api: {
    pluginConfig: { enableLlmQualityReview: true },
    runtime: { llm: { complete: async () => ({ text: response }) } },
  } });
  await completeInterview(app.tools);
  const denied = await app.submit();
  assert.equal(denied.code, "quality_gate_failed");
  assert.equal(denied.llm_reviewed, true);
  assert.deepEqual(await stores.lifecycleStore.entries(), []);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
  response = "incomplete";
  const retry = await app.submit();
  assert.equal(retry.ok, true);
  assert.equal(retry.revision, 1);
  assert.equal(retry.llm_reviewed, false);
  assert.match(retry.warnings.join(" "), /review degraded/);
});

test("commit rejects array-wrapped Markdown without coercion or side effects", async (t) => {
  const { boot, workspaceDir, stores } = fixture(t);
  const app = boot();
  await completeInterview(app.tools);
  const input = commitInput(buildValidDraftFiles());
  input.profile = [input.profile];
  input.projections["USER.md"] = [input.projections["USER.md"]];
  const result = await app.execute("persona_commit_initialization", input);
  assert.equal(result.code, "quality_gate_failed");
  assert.match(result.errors.join(" "), /PERSONA_PROFILE\.md/);
  assert.match(result.errors.join(" "), /USER\.md/);
  assert.deepEqual(await stores.lifecycleStore.entries(), []);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
});

test("a snapshot cannot be mistaken for a persona record and overwritten by initialization", async (t) => {
  const { boot, workspaceDir, stores } = fixture(t);
  const app = boot();
  const key = app.stateStore.scopeKey(workspaceDir);
  const snapshot = { profile_text: "old", soul_text: "soul", memory_text: "memory" };
  await stores.lifecycleStore.register(key, snapshot);
  await assert.rejects(completeInterview(app.tools), /Unexpected lifecycle record/);
  assert.equal((await app.submit()).code, "interview_not_ready");
  assert.deepEqual(await stores.lifecycleStore.lookup(key), snapshot);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
});

test("R16 preflight and rebuild reject USER.md exceeding 256 KiB post-merge before mutating storage or disk", async (t) => {
  const { boot, workspaceDir, file, stores } = fixture(t);
  const app = boot();
  const largeNotes = `- Name: Lin\n- What to call them: Lin\n- Pronouns: he/him\n- Timezone: Asia/Shanghai\n- Notes:\n  - ${"x".repeat(255 * 1024)}\n`;
  fs.writeFileSync(file("USER.md"), largeNotes, "utf8");

  const state = await completeInterview(app.tools, {
    mode: "rebuild",
    userFacts: { notes: "y".repeat(2000), notes_asked: true },
  });
  const files = withSample(buildValidDraftFiles(), state);
  assert.ok(Buffer.byteLength(files["USER.md"], "utf8") < 10 * 1024);

  const preflight = await app.execute("persona_interview_advance", {
    action: "preflight",
    draft: commitInput(files),
  });
  assert.equal(preflight.ok, false);
  assert.equal(preflight.code, "quality_gate_failed");
  assert.match(preflight.errors.join(" "), /256 KiB/);

  const committed = await app.execute("persona_rebuild_managed_profile", commitInput(files));
  assert.equal(committed.ok, false);
  assert.equal(committed.code, "quality_gate_failed");
  assert.match(committed.errors.join(" "), /256 KiB/);
  assert.equal(await app.lifecycleService.getRecord(workspaceDir), undefined);
  assert.equal(fs.readFileSync(file("USER.md"), "utf8"), largeNotes);
  assert.equal(fs.existsSync(file("SOUL.md")), false);
  assert.deepEqual(await stores.lifecycleStore.entries(), []);
});

test("R17b USER.md crash-after-write with inline note merged into multiline Notes recovers idempotently", async (t) => {
  const { boot, file, stores } = fixture(t);
  const app = boot();
  fs.writeFileSync(
    file("USER.md"),
    "- Name: Lin\n- What to call them: Lin\n- Pronouns: he/him\n- Timezone: Asia/Shanghai\n- Notes:\n  - 已有习惯\n",
    "utf8",
  );
  await completeInterview(app.tools, {
    mode: "rebuild",
    userFacts: { notes: "单行新备注", notes_asked: true },
  });

  const apply = stores.lifecycleStore.compareAndApply;
  let failedOnce = false;
  const fault = t.mock.method(stores.lifecycleStore, "compareAndApply", async (key, comparison, intent) => {
    const remaining = intent.value?.pending_initialization?.remaining;
    if (!failedOnce && Array.isArray(remaining) && !remaining.includes("USER.md") && remaining.includes("IDENTITY.md")) {
      failedOnce = true;
      throw new Error("checkpoint failed right after USER.md write");
    }
    return apply(key, comparison, intent);
  });

  const first = await app.submit(buildValidDraftFiles(), true);
  assert.equal(first.ok, false);
  assert.equal(first.code, "projection_pending");
  assert.equal(failedOnce, true);
  fault.mock.restore();

  const recovered = await boot().cmd("recover");
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.deepEqual(recovered.written_files, ["USER.md", "IDENTITY.md"]);
  const finalUser = fs.readFileSync(file("USER.md"), "utf8");
  assert.equal((finalUser.match(/已有习惯/g) ?? []).length, 1, finalUser);
  assert.equal((finalUser.match(/单行新备注/g) ?? []).length, 1, finalUser);
});
