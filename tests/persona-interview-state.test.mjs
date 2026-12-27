import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createInMemoryKeyedStoreV2 } = require("../dist/src/storage/keyed_store_adapter.js");
const {
  detectExplicitInitIntent,
  inspectUserMdGaps,
  InterviewStateManager,
} = require("../dist/src/interview/interview_state.js");
const {
  resolveAgentId,
  resolveWorkspaceDir,
} = require("../dist/src/runtime/workspace_resolver.js");

test("phased interview state machine runs Step 0 -> 8, warms cache after restart, and inspects USER.md gaps", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-interview-"));
  try {
    const store = createInMemoryKeyedStoreV2();
    const mgr = new InterviewStateManager(store);
    const sk = "agent:main:interview-1";

    const s0 = await mgr.advance(sk, {
      action: "start",
      mode: "rebuild",
      language: "zh",
      existingTargets: ["SOUL.md", "USER.md"],
    });
    assert.equal(s0.state.step, 0);
    assert.equal(s0.state.overwrite_confirmed, false);

    // Blocked before overwrite confirmation
    const blocked = await mgr.advance(sk, { action: "set_human_mbti", human_mbti: "INTJ" });
    assert.equal(blocked.ok, false);

    await mgr.advance(sk, { action: "confirm_overwrite", confirmed: true });
    const s2 = await mgr.advance(sk, { action: "set_human_mbti", human_mbti: "INTJ" });
    assert.equal(s2.state.persona_mbti, "ENFP");
    assert.equal(s2.state.step, 2);

    await mgr.advance(sk, { action: "set_gender", gender: "Female" });
    await mgr.advance(sk, { action: "set_name", persona_name: "Iris" });
    await mgr.advance(sk, { action: "set_age", persona_age: 27 });

    for (const [field, value] of [
      ["expressiveness", "medium"],
      ["pacing", "medium"],
      ["closeness_preference", "respectful"],
      ["emotional_intensity_tolerance", "medium"],
      ["first_need_when_distressed", "clarity_first"],
    ]) {
      const r = await mgr.advance(sk, {
        action: "set_support_mode_field",
        support_field: field,
        support_value: value,
      });
      assert.equal(r.ok, true);
    }

    // Fresh manager simulates process restart: warmupCache restores synchronous projection
    const mgr2 = new InterviewStateManager(store);
    assert.equal(mgr2.getCachedProjection(sk), undefined);
    const warmed = await mgr2.warmupCache();
    assert.equal(warmed, 1);
    assert.equal(mgr2.getCachedProjection(sk)?.step, 7);

    // Blank Pronouns in USER.md must be detected without matching next line
    fs.writeFileSync(
      path.join(workspaceDir, "USER.md"),
      "- Name: Lin\n- What to call them: Lin\n- Pronouns:\n- Timezone: Asia/Shanghai\n",
      "utf8",
    );
    const gaps = inspectUserMdGaps(workspaceDir);
    assert.equal(gaps.exists, true);
    assert.ok(gaps.missing.includes("Pronouns"));
    fs.writeFileSync(path.join(workspaceDir, "USER.md"),
      "- **What to call them:** Lin\n- **Pronouns:** he/him\n- **Timezone:** GMT+8 (Asia/Shanghai)\n");
    const legacy = inspectUserMdGaps(workspaceDir);
    assert.deepEqual(legacy.present, ["What to call them", "Pronouns", "Timezone"]);
    assert.equal(legacy.timezone, "GMT+8 (Asia/Shanghai)");
    fs.appendFileSync(path.join(workspaceDir, "USER.md"), "<!--\n- Support reception mode:\n  - pacing: fast\n-->\n");
    assert.ok(inspectUserMdGaps(workspaceDir).missing.includes("Support reception mode"));
    fs.appendFileSync(path.join(workspaceDir, "USER.md"), "- Support reception mode:\n  - pacing: fast\n");
    assert.ok(inspectUserMdGaps(workspaceDir).missing.includes("Support reception mode"));
    const unconfirmed = mgr2.buildActiveInterviewInjection({ ...(await mgr2.getState(sk)), overwrite_confirmed: false }, workspaceDir);
    assert.match(unconfirmed, /No USER.md was confirmed/);
    assert.doesNotMatch(unconfirmed, /GMT\+8/);
    fs.writeFileSync(path.join(workspaceDir, "USER.md"), Buffer.from([0xff]));
    assert.equal(inspectUserMdGaps(workspaceDir).unavailable, true);
    assert.match(mgr2.buildActiveInterviewInjection(await mgr2.getState(sk), workspaceDir), /could not be checked safely/);

    const s8 = await mgr2.advance(sk, {
      action: "set_user_facts",
      user_facts: { name: "Lin", pronouns: "he/him", pronouns_asked: true },
    });
    assert.equal(s8.state.step, 8);
    assert.match(mgr2.buildActiveInterviewInjection(s8.state, workspaceDir), /step=8/i);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("detectExplicitInitIntent handles ZH/EN triggers and ignores casual chat", () => {
  assert.deepEqual(detectExplicitInitIntent("初始化人格"), { mode: "init", language: "zh" });
  assert.deepEqual(detectExplicitInitIntent("重建人格"), { mode: "rebuild", language: "zh" });
  assert.deepEqual(detectExplicitInitIntent("initialize persona"), { mode: "init", language: "en" });
  assert.deepEqual(detectExplicitInitIntent("rebuild persona"), { mode: "rebuild", language: "en" });
  assert.equal(detectExplicitInitIntent("今天晚上吃什么"), null);
});

test("resolveAgentId and resolveWorkspaceDir follow strict priority and safe fallbacks", () => {
  assert.equal(resolveAgentId({ agentId: "custom", sessionKey: "agent:other:main" }), "custom");
  assert.equal(resolveAgentId({ sessionKey: "agent:stella:chat" }), "stella");
  assert.equal(resolveAgentId({}), "main");

  const wsA = path.resolve(os.tmpdir(), "ws-a");
  const wsB = path.resolve(os.tmpdir(), "ws-b");
  const wsC = path.resolve(os.tmpdir(), "ws-c");
  assert.equal(
    resolveWorkspaceDir({ config: { agents: { defaults: { workspace: wsB } } } }, { workspaceDir: wsA }),
    wsA,
  );
  assert.equal(
    resolveWorkspaceDir({ config: { agents: { defaults: { workspace: wsB } } } }, {}),
    wsB,
  );
  assert.equal(
    resolveWorkspaceDir(
      {
        config: {},
        runtime: { agent: { resolveAgentWorkspaceDir: () => wsC } },
      },
      { agentId: "main" },
    ),
    wsC,
  );
  assert.throws(() => resolveWorkspaceDir({
    config: { agents: { defaults: { workspace: wsB } } },
    runtime: { agent: { resolveAgentWorkspaceDir() { throw new Error("boom"); } } },
  }, { agentId: "child" }), /boom/);
  assert.throws(() => resolveWorkspaceDir({}, {}), /Unable to resolve/);
  assert.throws(() => resolveWorkspaceDir({
    config: { agents: { defaults: { workspace: wsB }, entries: { other: { workspace: wsC } } } },
  }, { agentId: "main" }), /Unable to resolve/);
  assert.equal(resolveWorkspaceDir({
    config: { agents: { defaults: { workspace: wsB }, entries: { other: { workspace: wsC } } } },
  }, { agentId: "other" }), wsC);
  assert.equal(resolveWorkspaceDir({
    config: { agents: { defaults: { workspace: wsB } } },
    runtime: { agent: { resolveAgentWorkspaceDir: (_, id) => id === "other" ? wsC : wsB } },
  }, { agentId: "other" }), wsC);
});
