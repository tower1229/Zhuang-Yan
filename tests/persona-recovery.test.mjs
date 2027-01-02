import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { reviewLegacy, changeDraft, nonce } from "../dist/src/runtime/persona_lifecycle_service.js";
import { difference } from "../dist/src/runtime/persona_doctor.js";
import { hash, stamp, WORKSPACE_TARGET_PATHS } from "../dist/src/profile/workspace_files.js";
import { buildPersonaContractFromProfile, parsePersonaProfileMarkdown } from "../dist/src/profile/profile_markdown.js";
import { PROFILE } from "../dist/src/profile/workspace_draft.js";
import { extractIdentityFields } from "../dist/src/profile/identity_card.js";
import { inspectUser } from "../dist/src/profile/user_file.js";
import { LEGACY_TARGETS } from "../dist/src/types/persona_contract.js";
import { MEMORY_BEGIN_MARKER, MEMORY_END_MARKER } from "../dist/src/profile/memory_file.js";

const recover = async (app, cmd = "recover") => JSON.parse(await app.cmd(cmd));
async function legacyPlan(app, keep = false) {
  const { ws } = app.scope;
  const draft = await reviewLegacy(app.lifecycle.records, ws, await app.record(), Number.MAX_SAFE_INTEGER, keep);
  return { draft, text: difference(ws.dir, draft) };
}

const read = name => fs.readFileSync(name, "utf8");

async function interrupted(f, target, { after = false, attempts = Infinity, code = "ENOSPC" } = {}) {
  const app = f.boot();
  await app.interview();
  await app.generate();
  const item = await app.review();
  const original = fs.renameSync;
  let matches = 0;
  fs.renameSync = (src, dest) => {
    if (dest === path.join(app.scope.ws.dir, target) && ++matches <= attempts) {
      if (after) original(src, dest);
      throw Object.assign(new Error("interruption"), { code });
    }
    return original(src, dest);
  };
  try {
    const result = await app.apply(item);
    assert.equal(result.committed, true, JSON.stringify(result));
    assert.equal(result.revision, 1);
    assert.equal(app.calls.length, 2);
    assert.equal(result.host_loaded, "unknown");
    return { result, matches, app, item };
  } finally { fs.renameSync = original; }
}

for (const target of WORKSPACE_TARGET_PATHS) {
  for (const after of [false, true]) {
    test(`restart ${after ? "after" : "before"} replacing ${target} verifies the same record and exact note count`, async t => {
      const f = fixture(t);
      fs.writeFileSync(f.file("USER.md"), "- Notes: BEFORE\r\n  - REMAINS\r\n");
      fs.writeFileSync(f.file("IDENTITY.md"), "- Custom: OUTSIDE_TEST\r\n");
      fs.writeFileSync(f.file("MEMORY.md"), "OLD_MEMORY");
      const { result, app, item } = await interrupted(f, target, { after });
      assert.deepEqual(result.pending, target === PROFILE ? [PROFILE] : [target, PROFILE]);
      if (target !== PROFILE) assert.equal(fs.existsSync(f.file(PROFILE)), false);
      const record = await app.record();
      assert.doesNotMatch(JSON.stringify(record), /OUTSIDE_TEST|BEFORE|REMAINS|OLD_MEMORY/);
      assert.equal(record.projection_recovery.plan.id, item.draft.id);
      assert.equal(await app.session(), undefined);
      assert.doesNotMatch(await app.cmd("export --sync"), /"committed":true/);
      app.dispose();
      fs.appendFileSync(f.file("IDENTITY.md"), "- New: LATER\r\n");
      const open = f.boot();
      let resumed = await recover(open);
      if (target === "USER.md" && !after) {
        assert.deepEqual(resumed.pending, ["USER.md", PROFILE]);
        assert.doesNotMatch(read(f.file("USER.md")), /PRIVATE_NOTE/);
        resumed = await recover(open, "restore USER.md notes");
      }
      assert.equal(resumed.synchronized, true, JSON.stringify(resumed));
      assert.equal(resumed.revision, 1);
      assert.equal(open.calls.length, 0);
      assert.equal((await open.record()).projection_recovery.plan, undefined);
      const user = read(f.file("USER.md"));
      assert.equal(inspectUser(user).count("PRIVATE_NOTE"), 1);
      assert.match(user, /BEFORE/);
      assert.match(user, /REMAINS/);
      assert.match(read(f.file("IDENTITY.md")), /OUTSIDE_TEST\r\n- New: LATER\r\n/);
      assert.equal(read(f.file("MEMORY.md")), "OLD_MEMORY");
      assert.equal((await recover(open)).action, "nothing_pending");
      assert.equal(fs.readdirSync(f.workspaceDir, { recursive: true }).some(n => n.endsWith(".tmp")), false);
    });
  }
}

for (const [attempts, count, synchronized] of [[2, 3, true], [10, 3, false]]) {
  test(`Windows EBUSY in a replace uses at most three attempts (${attempts} failures)`, async t => {
    const f = fixture(t);
    const { matches, result, app } = await interrupted(f, "SOUL.md", { code: "EBUSY", attempts });
    assert.equal(matches, count);
    assert.equal(result.synchronized, synchronized);
    assert.equal(fs.readdirSync(f.workspaceDir).some(n => n.endsWith(".tmp")), false);
    if (!synchronized) assert.equal((await recover(app)).synchronized, true);
  });
}

test("already written then deleted Notes cannot be resurrected by recover or a different field decision", async t => {
  const f = fixture(t);
  const { app } = await interrupted(f, "USER.md", { after: true });
  const user = f.file("USER.md");
  fs.writeFileSync(user, read(user).replace("  - PRIVATE_NOTE", "  - FROM_USER").replace("PRIVATE_USER", "EDITED_NAME"));
  assert.deepEqual((await recover(app)).pending, ["USER.md", PROFILE]);
  const partial = await recover(app, "keep USER.md notes");
  assert.deepEqual(partial.pending, ["USER.md", PROFILE]);
  assert.match(read(user), /EDITED_NAME/);
  assert.equal((await recover(app, "keep USER.md name")).synchronized, true);
  assert.doesNotMatch(read(user), /PRIVATE_/);
  assert.equal(inspectUser(read(user)).count("FROM_USER"), 1);
  const record = await app.record();
  assert.deepEqual(record.projection_recovery.last_receipt.retained, ["USER.md.notes", "USER.md.name"]);
  assert.equal(record.revision, 1);
});

test("after a different failure, a manual change to a checked SOUL must be reviewed and can be kept", async t => {
  const f = fixture(t);
  const { app } = await interrupted(f, "IDENTITY.md");
  const soul = f.file("SOUL.md");
  const approved = hash(read(soul));
  fs.writeFileSync(soul, "my own voice");
  assert.deepEqual((await recover(app)).pending, ["SOUL.md", PROFILE]);
  assert.equal((await recover(app, "keep SOUL.md")).synchronized, true);
  assert.equal(read(soul), "my own voice");
  assert.deepEqual((await app.record()).projection_recovery.retained_soul, { approved, actual: hash("my own voice") });
  assert.equal(JSON.parse(await app.cmd("doctor")).retained_soul, "matched");
});

test("locked identity conflict requires a verified backup, a failed backup cannot supersede the pending plan", async t => {
  const f = fixture(t);
  const { app, item } = await interrupted(f, "IDENTITY.md");
  const original = "- Name: Manual\n- Avatar: untouched\n";
  fs.writeFileSync(f.file("IDENTITY.md"), original);
  assert.deepEqual((await recover(app)).pending, ["IDENTITY.md", PROFILE]);
  assert.doesNotMatch(await app.cmd("keep IDENTITY.md name"), /"committed":true/);
  fs.mkdirSync(f.file("persona"), { recursive: true });
  const backup = f.file("persona/.backup-IDENTITY.md-" + hash(original));
  fs.writeFileSync(backup, "corrupted");
  assert.doesNotMatch(await app.cmd("restore IDENTITY.md"), /"committed":true/);
  assert.equal((await app.record()).projection_recovery.plan.id, item.draft.id);
  assert.equal(read(f.file("IDENTITY.md")), original);
  fs.unlinkSync(backup);
  const applied = await recover(app, "restore IDENTITY.md");
  assert.equal(applied.synchronized, true);
  assert.equal(applied.revision, 1);
  assert.equal(read(backup), original);
  assert.match(read(f.file("IDENTITY.md")), /- Avatar: untouched/);
  assert.equal(extractIdentityFields(read(f.file("IDENTITY.md"))).name, "Maya");
});

test("a correction atomically supersedes an old plan, preserving the edited PROFILE and unrelated pending work", async t => {
  const f = fixture(t);
  const { app, item } = await interrupted(f, "SOUL.md");
  const original = "locally revised profile";
  fs.mkdirSync(f.file("persona"), { recursive: true });
  fs.writeFileSync(f.file(PROFILE), original);
  const correction = "correct " + JSON.stringify({ type: "career_change", occupation_style: "金属雕刻" });
  const next = changeDraft(app.scope.ws, await app.record(), Number.MAX_SAFE_INTEGER, nonce(), 1,
    JSON.parse(correction.slice("correct ".length)), true);
  assert.equal(next.supersedes, item.draft.id);
  const store = f.stores.lifecycleStore;
  const cas = store.compareAndApply;
  store.compareAndApply = () => { throw new Error("disk full"); };
  assert.doesNotMatch(await app.cmd(correction), /"committed":true/);
  assert.equal((await app.record()).projection_recovery.plan.id, item.draft.id);
  assert.equal(read(f.file(PROFILE)), original);
  store.compareAndApply = cas;
  const done = await recover(app, correction);
  assert.equal(done.synchronized, true);
  assert.equal(done.revision, 2);
  assert.match(read(f.file(PROFILE)), /金属雕刻/);
  assert.equal(read(f.file("persona/.backup-PERSONA_PROFILE.md-" + hash(original))), original);
  assert.match(read(f.file("SOUL.md")), /Core Truths/);
  assert.equal((await app.apply(item)).ok, false);
  assert.equal((await recover(app)).action, "nothing_pending");
  assert.equal(app.calls.length, 2);
});

for (const at of [2, 3, 4, 5, 6, 7]) {
  test(`a failed durable checkpoint #${at} leaves enough evidence to converge without double charging`, async t => {
    const f = fixture(t);
    const app = f.boot();
    await app.interview();
    await app.generate();
    const item = await app.review();
    const store = f.stores.lifecycleStore;
    const cas = store.compareAndApply;
    let count = 0;
    store.compareAndApply = async (key, ...args) => {
      if (key === app.scope.ws.key && ++count === at) throw new Error("disk full");
      return cas(key, ...args);
    };
    const outcome = await app.apply(item);
    assert.equal(outcome.committed, true);
    assert.equal(outcome.synchronized, false);
    assert.equal(outcome.revision, 1);
    assert.equal(await app.session(), undefined);
    if (at === 7) {
      assert.equal(outcome.code, "checkpoint_pending");
      assert.equal(outcome.next, "/persona recover");
    }
    store.compareAndApply = cas;
    assert.equal((await app.record()).revision, 1);
    const recovered = await recover(f.boot());
    assert.equal(recovered.synchronized, true, JSON.stringify(recovered));
    assert.equal(recovered.revision, 1);
    assert.equal(inspectUser(read(f.file("USER.md"))).count("PRIVATE_NOTE"), 1);
    assert.equal(app.calls.length, 2);
  });
}

test("old ordinary projections need a fresh diff with explicit backup before any file write", async t => {
  const f = fixture(t);
  const app = f.boot();
  const record = await app.initialize();
  const current = read(f.file(PROFILE));
  record.projection_recovery = { profile_synced_revision: 0, identity_synced_revision: 0,
    pending_profile: true, pending_location: { type: "relocation", city: record.contract.identity.home_city } };
  await f.stores.lifecycleStore.register(record.workspace_key, record);
  fs.writeFileSync(f.file(PROFILE), "MANUAL");
  assert.equal((await recover(app)).next, "/persona review-legacy");
  assert.equal(read(f.file(PROFILE)), "MANUAL");
  assert.doesNotMatch(await app.cmd("export --sync"), /"committed":true/);
  const plan = await legacyPlan(app);
  assert.deepEqual(plan.draft.targets.map(t => t.name), [PROFILE, "IDENTITY.md"]);
  assert.equal((await recover(app, "review-legacy")).synchronized, true);
  assert.equal(read(f.file(PROFILE)), current);
  assert.equal((await app.record()).revision, 1);
});

async function oldPending(t) {
  const f = fixture(t);
  const app = f.boot();
  const record = await app.initialize();
  const snapshot = await app.lifecycle.records.snapshots.read(record);
  snapshot.memory_text = MEMORY_BEGIN_MARKER + "\npreviously approved\n" + MEMORY_END_MARKER;
  const identity_text = read(f.file("IDENTITY.md"));
  const user_text = "- Name: Alice\n";
  const draft_digest = stamp([snapshot.profile_text, snapshot.soul_text, snapshot.memory_text, user_text,
    extractIdentityFields(identity_text)]);
  const previous_digests = Object.fromEntries(LEGACY_TARGETS.map(n => [n, n === "IDENTITY.md" ? stamp({}) : "missing"]));
  record.projection_recovery = { profile_synced_revision: 0, identity_synced_revision: 0 };
  record.pending_initialization = { mode: "init", interview: { session_key: "legacy", id: "approved" },
    draft_digest, remaining: [...LEGACY_TARGETS], previous_digests, identity_text, user_text };
  await f.stores.lifecycleStore.register(record.snapshot_key, snapshot);
  await f.stores.lifecycleStore.register(record.workspace_key, record);
  for (const target of WORKSPACE_TARGET_PATHS) fs.unlinkSync(f.file(target));
  return { ...f, app };
}

test("a verifiable old five-file initialization can finish, including its previously authorized MEMORY block", async t => {
  const f = await oldPending(t);
  const app = f.boot();
  assert.equal((await recover(app)).synchronized, true);
  assert.equal(read(f.file("MEMORY.md")).includes("previously approved"), true);
  assert.equal(inspectUser(read(f.file("USER.md"))).fields.name, "Alice");
  assert.equal((await app.record()).revision, 1);
  assert.equal(app.calls.length, 0);
  assert.equal((await recover(app)).action, "nothing_pending");
});

test("changed memory blocks an old attempt until the owner explicitly keeps it, new flows always ignore it", async t => {
  const f = await oldPending(t);
  fs.writeFileSync(f.file("MEMORY.md"), "user memory");
  assert.equal((await recover(f.app)).pending[0], "MEMORY.md");
  assert.equal(read(f.file("MEMORY.md")), "user memory");
  assert.equal((await recover(f.app, "retain-old-memory")).synchronized, true);
  assert.equal(read(f.file("MEMORY.md")), "user memory");
  assert.deepEqual((await f.app.record()).projection_recovery.last_receipt.retained, ["MEMORY.md"]);
  assert.equal((await f.app.record()).revision, 1);
});

test("reapproving an uncertain note cannot overwrite another edited field or duplicate an existing note", async t => {
  const f = fixture(t);
  fs.writeFileSync(f.file("USER.md"), "- Name: Earlier\n");
  const { app } = await interrupted(f, "USER.md", { after: true });
  const user = f.file("USER.md");
  assert.doesNotMatch(await app.cmd("restore USER.md notes"), /"committed":true/);
  fs.writeFileSync(user, "- Name: Manual\n- Notes: my note\n");
  assert.doesNotMatch(await app.cmd("restore USER.md notes"), /"committed":true/);
  assert.deepEqual((await recover(app, "keep USER.md name")).pending, ["USER.md", PROFILE]);
  const result = await recover(app, "restore USER.md notes");
  assert.equal(result.synchronized, true);
  assert.match(read(user), /Name: Manual/);
  assert.equal(inspectUser(read(user)).count("PRIVATE_NOTE"), 1);
});

test("ambiguous old memory markers cannot be patched even if the prior digest matches", async t => {
  const f = await oldPending(t);
  const name = f.file("MEMORY.md");
  const record = await f.app.record();
  record.pending_initialization.previous_digests["MEMORY.md"] = hash("");
  await f.stores.lifecycleStore.register(record.workspace_key, record);
  for (const content of [MEMORY_BEGIN_MARKER, MEMORY_END_MARKER, MEMORY_BEGIN_MARKER + "\nx\n" + MEMORY_END_MARKER + "\n" + MEMORY_END_MARKER]) {
    fs.writeFileSync(name, content);
    assert.equal((await recover(f.app)).keep, "/persona retain-old-memory");
    assert.equal(read(name), content);
  }
  assert.equal((await recover(f.app, "retain-old-memory")).synchronized, true);
});

test("a missing legacy note cannot stall an owner who retains their current USER file", async t => {
  const f = await oldPending(t);
  const app = f.app;
  const record = await app.record();
  const plan = record.pending_initialization;
  const old = await app.lifecycle.records.snapshots.read(record);
  plan.user_text += "- Notes: intentionally deleted\n";
  plan.draft_digest = stamp([old.profile_text, old.soul_text, old.memory_text, plan.user_text, extractIdentityFields(plan.identity_text)]);
  await f.stores.lifecycleStore.register(record.workspace_key, record);
  const user = f.file("USER.md");
  fs.writeFileSync(user, "- Name: My own name\n");
  assert.equal((await recover(app)).keep, "/persona retain-old-user");
  assert.equal((await recover(app, "retain-old-user")).synchronized, true);
  assert.equal(read(user), "- Name: My own name\n");
  assert.deepEqual((await app.record()).projection_recovery.last_receipt.retained, ["USER.md"]);
});

test("v2 erased the completed USER payload. Reapprove identity from the durable contract without trusting unverified text", async t => {
  const f = await oldPending(t);
  const app = f.app;
  const record = await app.record();
  record.projection_recovery.profile_synced_revision = 1;
  Object.assign(record.pending_initialization, {
    remaining: ["IDENTITY.md"], user_text: "", identity_text: "- Name: UNVERIFIED\n- Vibe: OLD_COPY\n",
  });
  await f.stores.lifecycleStore.register(record.workspace_key, record);
  assert.equal((await recover(app)).next, "/persona review-legacy");
  assert.equal(fs.existsSync(f.file("IDENTITY.md")), false);
  const preview = await legacyPlan(app);
  assert.doesNotMatch(preview.text, /OLD_COPY|UNVERIFIED/);
  assert.equal((await recover(app, "review-legacy")).synchronized, true);
  assert.equal(extractIdentityFields(read(f.file("IDENTITY.md"))).name, "Maya");
  assert.equal((await app.record()).revision, 1);
});

// Generated by the actual v2 planInitialization writer at 6daa461. Only the original
// draft had Name, Age, Creature in this order. The retained card is canonicalized.
async function interruptedV2(t, position = 0, missingSnapshot = false) {
  const { card, snapshot, pending } = JSON.parse(read(new URL("./fixtures/initialization-v2-reordered.json", import.meta.url)));
  const digest = text => stamp([snapshot.profile_text, snapshot.soul_text, snapshot.memory_text,
    pending.user_text, extractIdentityFields(text)]);
  assert.equal(pending.draft_digest, digest(card));
  assert.notEqual(pending.draft_digest, digest(pending.identity_text));
  const f = fixture(t);
  const app = f.boot();
  const { key, dir, agent } = app.scope.ws;
  const contract = buildPersonaContractFromProfile(parsePersonaProfileMarkdown(snapshot.profile_text));
  const time = "2026-12-10T00:00:00.000Z";
  const record = {
    version: 2, workspace_key: key, workspace_dir: dir, agent_id: agent, managed: true, revision: 7,
    created_at: time, updated_at: time, contract, last_evolutions: {}, committed_events: {}, pending_receipts: {},
    projection_recovery: { profile_synced_revision: position ? 7 : 0, identity_synced_revision: 0 },
    pending_initialization: { ...pending, remaining: pending.remaining.slice(position) },
  };
  await f.stores.lifecycleStore.register(key, record);
  if (!missingSnapshot) await f.stores.lifecycleStore.register(key.replace(/^persona:/, "snapshot:"), snapshot);
  fs.mkdirSync(path.dirname(f.file(PROFILE)), { recursive: true });
  fs.writeFileSync(f.file(PROFILE), position ? "already completed" : "local profile");
  fs.writeFileSync(f.file("SOUL.md"), "local voice");
  fs.writeFileSync(f.file("MEMORY.md"), "untouched memory");
  fs.writeFileSync(f.file("USER.md"), "untouched owner");
  fs.writeFileSync(f.file("IDENTITY.md"), "- Avatar: local.png\n- Vibe: user style\n");
  return { ...f, app, record, snapshot };
}

for (const position of [0, 1]) {
  test("v2 reordered card, pause before " + LEGACY_TARGETS[position] + " requires explicit legacy reconciliation", async t => {
    const f = await interruptedV2(t, position);
    const { app, file } = f;
    const before = () => LEGACY_TARGETS.map(name => read(file(name)));
    const original = before();
    const result = await recover(app);
    assert.equal(result.next, "/persona review-legacy");
    assert.deepEqual(result.pending, LEGACY_TARGETS.slice(position));
    assert.deepEqual(before(), original);
    const item = await legacyPlan(app);
    assert.deepEqual(item.draft.targets.map(t => t.name), [PROFILE, "SOUL.md", "IDENTITY.md"].slice(position));
    assert.deepEqual(item.draft.retained, ["MEMORY.md", "USER.md"]);
    assert.match(item.text, /unverified/i);
    assert.match(item.text, /local voice/);
    assert.match(item.text, /hand-cut type/);
    assert.doesNotMatch(item.text, /untouched owner|untouched memory|old approved block|Ariel|dry wit/);
    assert.equal((await app.execute("persona_commit_initialization", {})).ok, false);
    assert.deepEqual(before(), original);
    const partial = { ...item.draft, targets: item.draft.targets.slice(1) };
    await assert.rejects(app.lifecycle.records.accept(app.scope.ws, partial, () => {}));
    await assert.rejects(app.lifecycle.records.accept(app.scope.ws, { ...item.draft, retained: [] }, () => {}));
    assert.equal((await recover(app, "review-legacy")).synchronized, true);
    const current = await app.record();
    assert.equal(current.pending_initialization, undefined);
    assert.equal(current.revision, 7);
    assert.deepEqual(current.projection_recovery.last_receipt.retained, ["MEMORY.md", "USER.md"]);
    assert.deepEqual(before().slice(2, 4), original.slice(2, 4));
    assert.equal(read(file("SOUL.md")), f.snapshot.soul_text);
    assert.equal(read(file("persona/.backup-SOUL.md-" + hash("local voice"))), "local voice");
    assert.equal(extractIdentityFields(read(file("IDENTITY.md"))).name, "Maya");
    assert.match(read(file("IDENTITY.md")), /Avatar: local.png\n- Vibe: user style/);
    if (position) assert.equal(read(file(PROFILE)), "already completed");
    else assert.match(read(file(PROFILE)), /revision: 7/);
    assert.equal((await recover(f.boot())).action, "nothing_pending");
    assert.equal(app.calls.length, 0);
  });
}

test("v2 review refuses a drifted diff or malformed plan and has an explicit keep-voice path", async t => {
  const f = await interruptedV2(t);
  const { app, record } = f;
  const item = await legacyPlan(app);
  fs.writeFileSync(f.file("SOUL.md"), "later edit");
  const { ws, guard } = app.scope;
  await assert.rejects(app.lifecycle.records.run(ws, guard, () => app.lifecycle.commit(ws, item.draft, guard)));
  assert.equal((await app.record()).revision, 7);
  assert.equal(read(f.file("SOUL.md")), "later edit");
  const valid = record.pending_initialization.remaining;
  for (const remaining of [["SOUL.md", "SOUL.md"], ["IDENTITY.md", "SOUL.md"], ["other"], []]) {
    record.pending_initialization.remaining = remaining;
    await f.stores.lifecycleStore.register(record.workspace_key, record);
    assert.doesNotMatch(await app.cmd("review-legacy"), /"committed":true/);
  }
  record.pending_initialization.remaining = valid;
  await f.stores.lifecycleStore.register(record.workspace_key, record);
  assert.equal((await recover(app, "review-legacy --keep-soul")).synchronized, true);
  assert.equal(read(f.file("SOUL.md")), "later edit");
  assert.equal(app.calls.length, 0);
});

test("a lost v2 snapshot can never replace SOUL or strand the approved contract", async t => {
  const { app, file } = await interruptedV2(t, 0, true);
  assert.equal((await recover(app)).next, "/persona review-legacy");
  const item = await legacyPlan(app, true);
  assert.deepEqual(item.draft.retained, ["SOUL.md", "MEMORY.md", "USER.md"]);
  assert.equal((await recover(app, "review-legacy --keep-soul")).synchronized, true);
  assert.equal(read(file("SOUL.md")), "local voice");
  assert.equal(app.calls.length, 0);
});
