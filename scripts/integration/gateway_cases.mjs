import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { answers } from "../../tests/helpers/candidate.mjs";

const sessionKey = "agent:main:main";
const profile = "persona/PERSONA_PROFILE.md";
function client({ rpc, model }) {
  async function turn(message, name, args = {}) {
    const start = model.requests.length;
    if (name) model.actions.push({ name, args });
    const { text } = await rpc("test.turn", { sessionKey, message });
    if (name) {
      const main = model.requests.slice(start).filter(r => r.kind === "main");
      assert.equal(model.actions.length, 0, "Host did not consume the test model action");
      assert.ok(main[0]?.available.includes(name), "Missing tool in coding profile " + name);
      const result = main.at(-1)?.responses.at(-1);
      if (result?.startsWith("{")) {
        const payload = JSON.parse(result);
        assert.notEqual(payload.ok, false, name + " " + payload.code);
      }
    }
    return text;
  }
  const status = () => rpc("persona.contract.get", { agentId: "main" });
  async function generate(rebuild = false) {
    const fields = Object.assign({}, ...answers.map(({ action, ...args }) => args));
    const action = rebuild ? "rebuild" : "start";
    const message = (rebuild ? "重建我的角色。" : "创建一个新角色。") +
      "我本人 INTJ，角色是 ISFP，女，Maya，27 岁，住无锡。请用这些偏好和个人资料给我看草稿。" +
      JSON.stringify({ preferences: fields.preferences, name: fields.name, notes: fields.notes });
    const text = await turn(message,
      "persona_interview_advance", { ...fields, action, city: "CN/Wuxi" });
    assert.match(text, /Maya/);
    assert.match(text, /审校通过/);
    assert.doesNotMatch(text, /PRIVATE_OLD|PRIVATE_MEMORY|draft_id|\/persona approve/);
    return text;
  }
  return { turn, status, generate };
}

function assertIsolated(inference) {
  assert.deepEqual(inference, [
    { review: false, private: false, messages: 2 },
    { review: true, private: false, messages: 2 },
  ]);
}

export async function verifyGateway(session, workspaceDir, token) {
  const { port, rpc, inference } = session;
  const { generate, status, turn } = client(session);
  const file = name => path.join(workspaceDir, name);
  const read = name => fs.readFileSync(file(name), "utf8");
  assert.equal((await status()).revision, 0);
  await assert.rejects(rpc("persona.contract.get", { agentId: "main", workspaceDir: path.dirname(workspaceDir) }));
  for (const tool of ["persona_commit_initialization", "persona_rebuild_managed_profile", "persona_apply_change"]) {
    const response = await fetch(`http://127.0.0.1:${port}/tools/invoke`, {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      signal: AbortSignal.timeout(30_000), body: JSON.stringify({ tool, sessionKey, args: {} }),
    });
    const result = await response.json();
    if (response.status === 200) {
      // Some hosts wrap a rejected tool result in a successful HTTP response.
      assert.equal(result.result?.details?.ok, false, "Unexpected direct access to " + tool + " " + JSON.stringify(result).slice(0, 400));
      assert.equal(result.result.details.code, "unverified_or_stale_request");
    } else {
      assert.ok([403, 404].includes(response.status));
      assert.equal(result.ok, false);
    }
    assert.equal((await status()).revision, 0);
  }
  fs.writeFileSync(file("USER.md"), "- Notes: PRIVATE_OLD\n");
  fs.writeFileSync(file("MEMORY.md"), "PRIVATE_MEMORY");
  fs.writeFileSync(file("IDENTITY.md"), "- Avatar: PRIVATE_CUSTOM\n");
  await generate();
  assertIsolated(inference);
  const initial = "persona_commit_initialization";
  assert.equal((await status()).revision, 0);
  assert.equal(fs.existsSync(file("SOUL.md")), false);
  assert.equal(fs.existsSync(file(profile)), false);
  await turn("这版很合适，就用它。", initial);
  const managed = await status();
  assert.equal(managed.revision, 1);
  assert.equal(managed.contract, undefined);
  assert.equal(JSON.parse(await turn("/persona status")).pending, false);
  assert.ok(read(profile).includes("Maya"));
  assert.match(read("USER.md"), /PRIVATE_OLD/);
  assert.ok(!read("SOUL.md").includes("PRIVATE_"));
  assert.match(read("IDENTITY.md"), /- Avatar: PRIVATE_CUSTOM/);
  assert.equal(read("MEMORY.md"), "PRIVATE_MEMORY");
  assertIsolated(inference);
  const params = { expected_revision: 1, patch: { type: "career_change", occupation_style: "银器修复师" } };
  for (const name of ["prepare", "commit"]) {
    assert.equal((await rpc("persona.effect." + name, { agentId: "main", ...params })).status, "retired");
  }
  await turn("你的工作已经正式转为银器修复师。", "persona_apply_change", params);
  assert.equal((await status()).revision, 2);
  assert.match(read(profile), /银器修复师/);
  assert.equal((await rpc("persona.contract.get", { agentId: "secondary" })).revision, 0);
  console.log("[integration] HTTP direct writes unavailable, draft adopted, direct evolution, 2 isolated calls, revision 2.");
  return { params, profileText: read(profile) };
}

export async function verifyRestart(session, workspaceDir, previous) {
  const { turn, generate, status } = client(session);
  assert.equal((await status()).revision, 2);
  await turn("上次的职业变更再同步一下。", "persona_apply_change", previous.params);
  assert.equal((await status()).revision, 2);
  assert.equal(fs.readFileSync(path.join(workspaceDir, profile), "utf8"), previous.profileText);
  assert.equal(JSON.parse(await turn("/persona recover")).action, "nothing_pending");
  assert.equal(session.inference.length, 0);
  await generate(true);
  assert.equal((await status()).revision, 2);
  await turn("用这份新版。", "persona_rebuild_managed_profile");
  assert.equal((await status()).revision, 3);
  assert.equal(JSON.parse(await turn("/persona status")).pending, false);
  assertIsolated(session.inference);
  assert.equal(fs.readFileSync(path.join(workspaceDir, "MEMORY.md"), "utf8"), "PRIVATE_MEMORY");
  const user = fs.readFileSync(path.join(workspaceDir, "USER.md"), "utf8");
  assert.equal(user.split("PRIVATE_NOTE").length, 2);
  console.log("[integration] Cold restart, replay, recovery and adopted rebuild verified, revision 3.");
}
