import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { buildLegacyV120ProfileFixture } from "./helpers/persona-draft-fixture.mjs";
import { PROFILE } from "../dist/src/profile/workspace_draft.js";
import { importDraft } from "../dist/src/runtime/persona_lifecycle_service.js";
import { hash } from "../dist/src/profile/workspace_files.js";

function initial(t) {
  const f = fixture(t);
  fs.mkdirSync(f.file("persona"));
  const legacy = buildLegacyV120ProfileFixture();
  fs.writeFileSync(f.file(PROFILE), legacy);
  const external = {
    "SOUL.md": "Original SOUL\n",
    "MEMORY.md": "Original MEMORY\n",
    "IDENTITY.md": "- Name: 星籁 (Stella)\n- Avatar: broken/does-not-exist\n- AvatarsDir: /external/\n",
    "USER.md": "- Name: Lin\n- Notes:\n  - closeness_preference: reserved\n- Support reception mode:\n  - closeness_preference: proactive\n",
  };
  for (const [name, text] of Object.entries(external)) fs.writeFileSync(f.file(name), text);
  function verify() {
    for (const [name, text] of Object.entries(external)) assert.equal(fs.readFileSync(f.file(name), "utf8"), text);
  }
  return { ...f, legacy, verify };
}

for (const sync of [false, true]) {
  test(`v1.2 adoption with sync=${sync} checks sources before writing, other files stay byte-identical`, async t => {
    const { boot, file, legacy, verify } = initial(t);
    const app = boot();
    const action = sync ? "adopt --sync" : "adopt";
    const read = () => fs.readFileSync(file(PROFILE), "utf8");
    const { ws, guard } = app.scope;
    const before = importDraft(ws, undefined, sync, Date.now() + 60000);
    assert.equal(before.targets.length, sync ? 1 : 0);
    verify();
    assert.equal(await app.record(), undefined);
    assert.equal(read(), legacy);
    fs.appendFileSync(file(PROFILE), "\n");
    await assert.rejects(app.lifecycle.records.run(ws, guard, () => app.lifecycle.commit(ws, before, guard)));
    assert.equal(await app.record(), undefined);
    assert.equal(JSON.parse(await app.cmd(action)).revision, 1);
    const current = await app.record();
    assert.equal(current.contract.identity.home_city, "深圳");
    assert.equal(current.contract.rich.display_name, "星籁 (Stella)");
    assert.equal(current.contract.soul.closeness_preference, undefined);
    assert.equal(current.projection_recovery.baseline[PROFILE], hash(read()));
    if (sync) {
      assert.match(read(), /revision: 1/);
      assert.equal(fs.readFileSync(file("persona/.backup-PERSONA_PROFILE.md-" + hash(legacy + "\n")), "utf8"), legacy + "\n");
    } else assert.equal(read(), legacy + "\n");
    assert.doesNotMatch(await app.cmd("adopt"), /persona approve/);
    assert.equal(app.calls.length, 0);
    verify();
  });
}

test("manual edits to PROFILE must be preserved, readonly export and ordinary sync cannot hide drift", async t => {
  const { boot, file } = fixture(t);
  const app = boot();
  const record = await app.initialize();
  const original = fs.readFileSync(file(PROFILE), "utf8");
  assert.equal(await app.cmd("export"), original);
  assert.equal(JSON.parse(await app.cmd("export --sync")).revision, record.revision);
  fs.writeFileSync(file(PROFILE), "MANUAL");
  assert.doesNotMatch(await app.cmd("export --sync"), /persona approve/);
  assert.equal(JSON.parse(await app.cmd("doctor")).profile, "edited");
  assert.equal(JSON.parse(await app.cmd("restore PROFILE")).revision, 1);
  assert.equal(fs.readFileSync(file(PROFILE), "utf8"), original);
  assert.equal(fs.readFileSync(file("persona/.backup-PERSONA_PROFILE.md-" + hash("MANUAL")), "utf8"), "MANUAL");
});

test("opting out of private context or changing audience suppresses even durable deltas", async t => {
  const f = fixture(t);
  const app = f.boot();
  await app.initialize();
  assert.equal(JSON.parse(await app.cmd('correct {"type":"career_change","occupation_style":"CAREER_MARKER"}')).revision, 2);
  const prompt = async (runtime, overrides) => runtime.hooks.get("before_prompt_build")?.({ prompt: "?" }, {
    ...f.ctx, trigger: "user", runId: "new", memoryAudience: { kind: "owner-private", agentId: "main" },
    assertMemoryAudienceCurrent() {}, ...overrides,
  });
  const current = await prompt(app);
  assert.match(current.prependContext, /CAREER_MARKER/);
  assert.doesNotMatch(current.prependSystemContext, /CAREER_MARKER/);
  for (const change of [{ memoryAudience: undefined }, { readOnly: true }, { trigger: "cron" },
    { turnTainted: true }, { memoryAudience: { kind: "conversation" } }]) assert.equal(await prompt(app, change), undefined);
  for (const key of ["allowPromptModification", "allowConversationAccess"]) {
    const protectedApp = f.boot({ api: { config: { plugins: { entries: { "persona-plugin": { hooks: { [key]: false } } } } } } });
    assert.equal(await prompt(protectedApp), undefined);
  }
  let checks = 0;
  assert.equal(await prompt(app, { assertMemoryAudienceCurrent() { if (++checks > 1) throw new Error("gone"); } }), undefined);
  assert.equal(await prompt(f.boot({ api: { pluginConfig: { enablePromptInjection: false } } })), undefined);
  app.dispose();
  assert.equal(await prompt(app), undefined);
});

test("adopted legacy field survives export verbatim and can be removed without editing USER", async t => {
  const { boot, file, verify } = initial(t);
  const old = fs.readFileSync(file(PROFILE), "utf8").replace("## Soul\n", "## Soul\n- closeness_preference: reserved\n");
  fs.writeFileSync(file(PROFILE), old);
  const app = boot();
  assert.equal(JSON.parse(await app.cmd("adopt")).revision, 1);
  assert.match(await app.cmd("export"), /closeness_preference: reserved/);
  assert.equal(JSON.parse(await app.cmd("clear-legacy-closeness")).revision, 2);
  assert.equal((await app.record()).contract.soul.closeness_preference, undefined);
  assert.doesNotMatch(await app.cmd("export"), /closeness_preference/);
  verify();
});

test("owner explicitly reuses a qualified candidate and sees similarity without an automatic reroll", async t => {
  const { boot } = fixture(t);
  const app = boot();
  await app.initialize();
  await app.interview({ init: "init --rebuild --en --city CN/Wuxi" });
  await app.generate();
  assert.match(await app.cmd("candidate"), /Rebuild draft/);
  const item = await app.review();
  assert.equal(item.draft.similarity, 1);
  assert.equal((await app.apply(item)).revision, 2);
  assert.equal(app.calls.length, 4);
});

test("expired drafts cannot be adopted after a restart even when the owner saw the full text", async t => {
  const { boot } = fixture(t);
  const app = boot();
  await app.interview();
  const item = await app.review();
  const later = (await app.session()).expires + 1;
  t.mock.method(Date, "now", () => later);
  const restarted = boot();
  assert.equal((await restarted.apply(item)).code, "no_interview");
  assert.equal(await restarted.record(), undefined);
  assert.equal(restarted.calls.length, 0);
});

test("no volatile fallback can create a persona if the retained service is unavailable", async t => {
  const { boot, workspaceDir } = fixture(t);
  const app = boot({ stores: {} });
  assert.doesNotMatch(await app.cmd("init"), /MBTI/);
  assert.doesNotMatch(await app.cmd("status"), /"managed":false/);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
  assert.equal(app.calls.length, 0);
});
