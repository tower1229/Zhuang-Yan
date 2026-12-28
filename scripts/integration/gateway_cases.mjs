import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { commitInput, completeInterview, withSample } from "../../tests/helpers/interview.mjs";
import { buildRebuildDraftFiles, buildValidDraftFiles } from "../../tests/helpers/persona-draft-fixture.mjs";

export async function verifyGateway({ port, rpc }, workspaceDir, token) {
  // 4a. WS RPC persona.contract.get
  const got1 = await rpc("persona.contract.get", { workspaceDir });
  assert.equal(got1.ok, true, JSON.stringify(got1));
  assert.equal(got1.managed, true);
  assert.equal(got1.revision, 5);
  assert.equal(got1.contract.identity.home_city, "成都");
  assert.equal(got1.contract.appearance.default_home_style, "浅米色针织家居服");
  assert.equal(got1.contract.soul.aesthetic_bias, "暖阳自然胶片感");
  assert.equal(got1.contract.identity.base_environment, "西湖边带阳台的阁楼画室");
  assert.ok(got1.contract.memory.long_term_habits.includes("每晚睡前写三句观察日记"));
  assert.deepEqual(got1.capabilities.transports, ["after_tool_call", "gateway_rpc"]);
  assert.equal(got1.capabilities.after_tool_call_protocol, "after_tool_call_v2");
  assert.equal(got1.capabilities.allowed_change_types.length, 6);
  const userPath = path.join(workspaceDir, "USER.md");
  const initialUser = fs.readFileSync(userPath, "utf8");
  assert.match(initialUser, /- Support reception mode:\n  - expressiveness: medium[\s\S]*  - first_need_when_distressed: emotion_first/);
  assert.equal(got1.contract.soul.closeness_preference, "respectful");

  for (const [type, field, list] of [
    ["living_environment_change", "common_zones", got1.contract.identity.common_zones],
    ["appearance_style_shift", "style_constraints", got1.contract.appearance.style_constraints],
  ]) {
    assert.ok(list.length > 0);
    const rejected = await rpc("persona.effect.prepare", {
      workspaceDir, transition_event_id: "invalid-" + field, patch: { type, [field + "_remove"]: list },
    });
    assert.equal(rejected.status, "rejected", JSON.stringify(rejected));
    assert.match(rejected.reason, new RegExp(field));
    assert.equal(rejected.revision, 5);
  }

  // 4b. Real Gateway before_tool_call critical approval blocks unapproved persona_commit_initialization
  // /healthz and WS RPC can become available before the HTTP tool policy is ready.
  const toolsUrl = `http://127.0.0.1:${port}/tools/invoke`;
  const toolHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const sessionKey = "agent:main:approval-check";
  const deadline = Date.now() + 60_000;
  for (;;) {
    const probe = await fetch(toolsUrl, {
      method: "POST",
      headers: toolHeaders,
      body: JSON.stringify({ tool: "persona_lifecycle_status", sessionKey, args: {} }),
      signal: AbortSignal.timeout(10_000),
    });
    const status = await probe.json();
    if (probe.status === 503 && status.error?.type === "unavailable" && Date.now() < deadline) {
      await pause(500);
      continue;
    }
    assert.equal(probe.status, 200, JSON.stringify(status));
    assert.equal(status.ok, true);
    break;
  }
  const interview = {
    name: "persona_interview_advance",
    async execute(_, args) {
      const response = await fetch(toolsUrl, {
        method: "POST", headers: toolHeaders, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ tool: this.name, sessionKey, args }),
      });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body.result;
    },
  };
  const ready = await completeInterview([interview], {
    mode: "rebuild", human: "ENTP", name: "Clara", age: 30, closeness: "reserved",
  });
  assert.notEqual(ready.sample.home_city, got1.contract.identity.home_city);
  const files = withSample(buildRebuildDraftFiles(buildValidDraftFiles()), ready);
  const preflight = await interview.execute("check", { action: "preflight", draft: commitInput(files) });
  assert.equal(preflight.details.ok, true, JSON.stringify(preflight.details));
  for (const tool of ["persona_commit_initialization", "persona_rebuild_managed_profile"]) {
    const unapprovedTool = await fetch(toolsUrl, {
      method: "POST",
      headers: toolHeaders,
      signal: AbortSignal.timeout(130_000),
      body: JSON.stringify({ tool, sessionKey, args: commitInput(files) }),
    });
    const unapprovedBody = await unapprovedTool.json();
    assert.equal(unapprovedTool.status, 403, JSON.stringify(unapprovedBody));
    if (tool === "persona_rebuild_managed_profile") {
      assert.match(JSON.stringify(unapprovedBody), /approval|审批|批准/i);
      assert.doesNotMatch(JSON.stringify(unapprovedBody), /approval blocked/i);
    } else {
      assert.match(JSON.stringify(unapprovedBody), /interview_not_ready/i);
    }
    assert.equal(unapprovedBody.ok, false, `Missing approval gate on ${tool}`);
  }

  // 4c. Simulate the user setting Avatar and an agent appending to MEMORY.md.
  assert.equal(fs.readFileSync(userPath, "utf8"), initialUser);
  const editedUser = initialUser.replace("closeness_preference: respectful", "closeness_preference: reserved");
  assert.notEqual(editedUser, initialUser);
  fs.writeFileSync(userPath, editedUser);
  const identityPath = path.join(workspaceDir, "IDENTITY.md");
  fs.appendFileSync(identityPath, "- Avatar: avatars/stella-selfie-live.png\n- AvatarsDir: avatars/\n", "utf8");
  const memoryPath = path.join(workspaceDir, "MEMORY.md");
  fs.appendFileSync(memoryPath, "\n- Runtime memory appended by OpenClaw agent.\n", "utf8");

  // 4d. WS RPC relocation prepare -> commit -> idempotent retry (revision 6)
  const prep1 = await rpc("persona.effect.prepare", {
    workspaceDir,
    transition_event_id: "int-evt-reloc-1",
    patch: { type: "relocation", city: "杭州", timezone: "Asia/Shanghai" },
  });
  assert.equal(prep1.status, "prepared", JSON.stringify(prep1));

  const relocationCommit = {
    workspaceDir,
    receipt_id: prep1.receipt_id,
    transition_event_id: "int-evt-reloc-1",
    patch_digest: prep1.patch_digest,
  };
  const commit1 = await rpc("persona.effect.commit", relocationCommit);
  assert.equal(commit1.status, "committed", JSON.stringify(commit1));
  assert.equal(commit1.idempotent, false);
  assert.equal(commit1.revision, 6);
  assert.equal(commit1.contract.identity.home_city, "杭州");

  const identityAfter = fs.readFileSync(identityPath, "utf8");
  assert.match(identityAfter, /^- City: 杭州$/m);
  assert.match(identityAfter, /^- Avatar: avatars\/stella-selfie-live\.png$/m);
  assert.match(identityAfter, /^- AvatarsDir: avatars\/$/m);
  assert.match(fs.readFileSync(memoryPath, "utf8"), /Runtime memory appended by OpenClaw agent/);

  const commit1Retry = await rpc("persona.effect.commit", relocationCommit);
  assert.equal(commit1Retry.status, "committed");
  assert.equal(commit1Retry.idempotent, true);
  assert.equal(commit1Retry.revision, 6);

  // 4e. WS RPC career_change prepare -> commit (revision 7)
  const prep2 = await rpc("persona.effect.prepare", {
    workspaceDir,
    transition_event_id: "int-evt-career-1",
    patch: { type: "career_change", occupation_style: "独立绘本作者与策展顾问" },
  });
  assert.equal(prep2.status, "prepared", JSON.stringify(prep2));
  const careerCommit = {
    workspaceDir,
    receipt_id: prep2.receipt_id,
    transition_event_id: "int-evt-career-1",
    patch_digest: prep2.patch_digest,
  };
  // In the isolated workspace only, block the atomic rename for this revision.
  const profilePath = path.join(workspaceDir, "persona", "PERSONA_PROFILE.md");
  const backupPath = profilePath + ".before-recovery";
  fs.renameSync(profilePath, backupPath);
  fs.mkdirSync(profilePath);
  try {
    const commit2 = await rpc("persona.effect.commit", careerCommit);
    assert.equal(commit2.status, "committed", JSON.stringify(commit2));
    assert.equal(commit2.revision, 7);
    assert.ok(commit2.projection_warning, JSON.stringify(commit2));
    assert.deepEqual(commit2.synced_files, []);
  } finally {
    fs.rmdirSync(profilePath);
    fs.renameSync(backupPath, profilePath);
  }
  assert.match(fs.readFileSync(profilePath, "utf8"), /revision: 6/);
  console.log("[integration] Layer 2 Gateway Process #1 WS RPC + approval gate + unlocked Avatar/MEMORY coexistence passed (revision 7).");
  return { careerCommit, relocationCommit, relocationTime: commit1.updated_at, identityAfter, editedUser };
}

export async function verifyRestart({ rpc }, workspaceDir, previous) {
  const { careerCommit, relocationCommit, relocationTime, identityAfter } = previous;
  const profilePath = path.join(workspaceDir, "persona", "PERSONA_PROFILE.md");
  const identityPath = path.join(workspaceDir, "IDENTITY.md");
  const memoryPath = path.join(workspaceDir, "MEMORY.md");
  const gotAfterRestart = await rpc("persona.contract.get", { workspaceDir });
  assert.equal(gotAfterRestart.ok, true, JSON.stringify(gotAfterRestart));
  assert.equal(gotAfterRestart.managed, true);
  assert.equal(gotAfterRestart.revision, 7);
  assert.equal(gotAfterRestart.contract.identity.home_city, "杭州");
  assert.equal(gotAfterRestart.contract.identity.occupation_style, "独立绘本作者与策展顾问");
  assert.equal(gotAfterRestart.contract.appearance.default_home_style, "浅米色针织家居服");
  assert.equal(gotAfterRestart.contract.soul.aesthetic_bias, "暖阳自然胶片感");
  assert.equal(gotAfterRestart.contract.identity.base_environment, "西湖边带阳台的阁楼画室");
  assert.ok(gotAfterRestart.contract.memory.long_term_habits.includes("每晚睡前写三句观察日记"));
  assert.deepEqual(gotAfterRestart.contract.world_rhythm_constraints.sleep, {
    start: "01:30",
    end: "09:30",
  });
  const retry = await rpc("persona.effect.commit", careerCommit);
  assert.equal(retry.status, "committed", JSON.stringify(retry));
  assert.equal(retry.idempotent, true);
  assert.equal(retry.revision, 7);
  assert.deepEqual(retry.synced_files, ["persona/PERSONA_PROFILE.md"]);
  assert.equal(retry.projection_warning, undefined);
  const recovered = fs.readFileSync(profilePath, "utf8");
  assert.match(recovered, /revision: 7/);
  assert.match(recovered, /独立绘本作者与策展顾问/);
  assert.equal(fs.readFileSync(identityPath, "utf8"), identityAfter);
  assert.match(fs.readFileSync(memoryPath, "utf8"), /Runtime memory appended by OpenClaw agent/);
  assert.equal(fs.readFileSync(path.join(workspaceDir, "USER.md"), "utf8"), previous.editedUser);
  assert.equal(gotAfterRestart.contract.soul.closeness_preference, "respectful");
  const settled = await rpc("persona.effect.commit", careerCommit);
  assert.deepEqual(settled.synced_files, []);
  assert.equal(settled.revision, 7);
  const replay = await rpc("persona.effect.commit", relocationCommit);
  assert.equal(replay.idempotent, true);
  assert.equal(replay.revision, 6);
  assert.equal(replay.updated_at, relocationTime);
  assert.equal(replay.current_revision, 7);
  assert.equal(replay.current_updated_at, gotAfterRestart.updated_at);
  assert.deepEqual(replay.contract, gotAfterRestart.contract);
  assert.deepEqual(replay.synced_files, []);
  const archived = await rpc("persona.effect.prepare", {
    agentId: "secondary", transition_event_id: "secondary-0",
    patch: { type: "career_change", occupation_style: "secondary-role-0" },
    expected_revision: 1,
  });
  assert.equal(archived.status, "already_committed", JSON.stringify(archived));
  assert.equal(archived.revision, 2);
  const other = await rpc("persona.contract.get", { agentId: "secondary" });
  assert.equal(other.revision, 202);
  assert.equal(archived.current_revision, other.revision);
  assert.equal(archived.current_updated_at, other.updated_at);
  assert.equal(other.contract.rich.display_name, "Mira");
  assert.equal(other.contract.identity.occupation_style, "secondary-role-200");
  console.log("[integration] Secondary agent workspace isolated, archived event recognized after 201 commits and restart.");
  console.log("[integration] Layer 3 Gateway restart and idempotent file recovery passed (revision 7, all 6 domains retained).");
}
