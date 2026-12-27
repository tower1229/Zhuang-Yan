import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  PersonaStateStore,
  MAX_COMMITTED_EVENTS,
  MAX_PENDING_RECEIPTS,
} = require("../dist/src/storage/persona_state_store.js");
const { createInMemoryKeyedStoreV2 } = require("../dist/src/storage/keyed_store_adapter.js");
const { computePatchDigest } = require("../dist/src/contracts/patch_validator.js");
const {
  buildPersonaContractFromProfile,
  parsePersonaProfileMarkdown,
} = require("../dist/src/profile/profile_markdown.js");
const { buildValidDraftFiles } = await import("./helpers/persona-draft-fixture.mjs");

function sampleContract(overrides = {}) {
  const files = buildValidDraftFiles(overrides);
  const parsed = parsePersonaProfileMarkdown(files["persona/PERSONA_PROFILE.md"]);
  return {
    contract: buildPersonaContractFromProfile(parsed),
    draftSnapshot: {
      profile_text: files["persona/PERSONA_PROFILE.md"],
      soul_text: files["SOUL.md"],
      memory_text: files["MEMORY.md"],
    },
  };
}

test("unverified initialization, adoption or rebuild cannot stage a snapshot or replace a good home", async () => {
  const store = createInMemoryKeyedStoreV2();
  const state = new PersonaStateStore(store);
  const workspaceDir = "/tmp/unverified-city";
  const bad = { workspaceDir, ...sampleContract({ city: "纸上虚构城" }) };
  const good = { workspaceDir, ...sampleContract({ city: "成都" }) };
  const register = store.register.bind(store);
  let writes = 0;
  store.register = (...args) => { writes++; return register(...args); };
  assert.equal((await state.commitInitialization(bad)).code, "unverified_home_city");
  assert.equal((await state.adoptLegacyRecord(bad)).code, "unverified_home_city");
  assert.equal(await state.getRecord(workspaceDir), undefined);
  assert.equal(writes, 0);
  const first = await state.commitInitialization(good);
  assert.equal(first.record.contract.identity.home_city_id, "CN-510100");
  const stored = await state.getRecord(workspaceDir);
  assert.equal((await state.rebuildManagedRecord(bad)).code, "unverified_home_city");
  assert.equal((await state.rebuildManagedRecord({ ...good, sample: { baseline: 1, home_city: "上海" } })).code, "unverified_home_city");
  assert.equal(writes, 1);
  assert.deepEqual(await state.getRecord(workspaceDir), stored);
});

test("separate snapshot key keeps StoredPersonaRecordV2 compact and JSON-clean", async () => {
  const rawStore = createInMemoryKeyedStoreV2();
  const stateStore = new PersonaStateStore(rawStore);
  const { contract, draftSnapshot } = sampleContract();

  const init = await stateStore.commitInitialization({
    workspaceDir: "/tmp/ws-snapshot",
    agentId: "main",
    contract,
    draftSnapshot,
  });
  assert.equal(init.ok, true);
  assert.equal(init.revision, 1);

  const scopeKey = stateStore.scopeKey("/tmp/ws-snapshot", "main");
  const snapshotKey = scopeKey.replace(/^persona:/, "snapshot:");
  const storedRecord = await rawStore.lookup(scopeKey);
  const storedSnapshot = await stateStore.getDraftSnapshot("/tmp/ws-snapshot", "main");

  assert.equal("previous_draft_snapshot" in storedRecord, false);
  assert.ok(storedRecord.snapshot_key.startsWith(snapshotKey + ":"));
  assert.ok(await rawStore.lookup(storedRecord.snapshot_key));
  assert.equal(storedSnapshot.soul_text, draftSnapshot.soul_text);

  // Duplicate initialization is rejected
  const dup = await stateStore.commitInitialization({
    workspaceDir: "/tmp/ws-snapshot",
    agentId: "main",
    contract,
    draftSnapshot,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "already_managed");

  // Rebuild increments revision and refreshes snapshot
  const rebuild = await stateStore.rebuildManagedRecord({
    workspaceDir: "/tmp/ws-snapshot",
    agentId: "main",
    contract: sampleContract({ displayName: "Clara", city: "杭州" }).contract,
    draftSnapshot: { profile_text: "p2", soul_text: "s2", memory_text: "m2" },
  });
  assert.equal(rebuild.ok, true);
  assert.equal(rebuild.revision, 2);
  assert.equal(await rawStore.lookup(storedRecord.snapshot_key), undefined);
  assert.equal((await stateStore.getDraftSnapshot("/tmp/ws-snapshot", "main")).profile_text, "p2");
});

test("failed rebuild staging or CAS never replaces the active snapshot, including legacy keys", async (t) => {
  const store = createInMemoryKeyedStoreV2();
  const state = new PersonaStateStore(store, { maxCasRetries: 2 });
  const workspaceDir = "/tmp/ws-rebuild-baseline";
  const original = { workspaceDir, ...sampleContract() };
  const replacement = { workspaceDir, ...sampleContract({ displayName: "Clara" }) };
  const init = await state.commitInitialization(original);
  const fail = t.mock.method(store, "register", async () => { throw new Error("staging refused"); });
  await assert.rejects(state.rebuildManagedRecord(replacement), /staging refused/);
  fail.mock.restore();
  assert.equal((await state.getRecord(workspaceDir)).snapshot_key, init.record.snapshot_key);

  const conflicts = t.mock.method(store, "compareAndApply", async () => ({ status: "conflict" }));
  await assert.rejects(state.rebuildManagedRecord(replacement), /CAS conflict/);
  conflicts.mock.restore();
  assert.equal((await store.entries()).length, 2);
  assert.equal((await state.getRecord(workspaceDir)).revision, 1);
  assert.deepEqual(await state.getDraftSnapshot(workspaceDir), original.draftSnapshot);

  const legacy = createInMemoryKeyedStoreV2();
  const { snapshot_key, ...record } = init.record;
  const legacyKey = record.workspace_key.replace("persona:", "snapshot:");
  await legacy.register(legacyKey, original.draftSnapshot);
  await legacy.register(record.workspace_key, record);
  const upgraded = new PersonaStateStore(legacy);
  assert.deepEqual(await upgraded.getDraftSnapshot(workspaceDir), original.draftSnapshot);
  assert.equal((await upgraded.rebuildManagedRecord(replacement)).revision, 2);
  assert.deepEqual(await upgraded.getDraftSnapshot(workspaceDir), replacement.draftSnapshot);
  assert.equal(await legacy.lookup(legacyKey), undefined);
});

test("CAS concurrency serializes 20 parallel direct evolutions with zero lost updates", async () => {
  const rawStore = createInMemoryKeyedStoreV2();
  const stateStore = new PersonaStateStore(rawStore);
  const { contract, draftSnapshot } = sampleContract();
  await stateStore.commitInitialization({
    workspaceDir: "/tmp/ws-cas",
    agentId: "main",
    contract,
    draftSnapshot,
  });

  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => {
      const patch = { type: "relocation", city: i % 2 ? "深圳" : "杭州" };
      return stateStore.applyDirectEffect({
        workspaceDir: "/tmp/ws-cas",
        agentId: "main",
        transitionEventId: `evt-cas-${i + 1}`,
        patch,
        patchDigest: computePatchDigest(patch),
      });
    }),
  );

  assert.ok(results.every((r) => r.status === "committed" && r.idempotent === false));
  const revisions = results.map((r) => r.revision).sort((a, b) => a - b);
  assert.deepEqual(
    revisions,
    Array.from({ length: 20 }, (_, i) => i + 2),
  );
  const finalRecord = await stateStore.getRecord("/tmp/ws-cas", "main");
  assert.equal(finalRecord.revision, 21);
});

test("prepareEffect returns already_committed without creating orphan receipts, and bounds history", async () => {
  const rawStore = createInMemoryKeyedStoreV2();
  let now = Date.parse("2026-12-26T00:00:00.000Z");
  const stateStore = new PersonaStateStore(rawStore, { now: () => now });
  const { contract, draftSnapshot } = sampleContract();
  await stateStore.commitInitialization({
    workspaceDir: "/tmp/ws-bounds",
    agentId: "main",
    contract,
    draftSnapshot,
  });

  const patch = { type: "relocation", city: "杭州" };
  const prep1 = await stateStore.prepareEffect({
    workspaceDir: "/tmp/ws-bounds",
    transitionEventId: "evt-dup-1",
    patch,
  });
  assert.equal(prep1.status, "prepared");
  const commit1 = await stateStore.commitEffect({
    workspaceDir: "/tmp/ws-bounds",
    receiptId: prep1.receipt_id,
    transitionEventId: "evt-dup-1",
    patchDigest: prep1.patch_digest,
  });
  assert.equal(commit1.status, "committed");
  assert.equal(commit1.revision, 2);

  // Re-preparing the same event+patch returns already_committed with 0 pending receipts
  const prepReplay = await stateStore.prepareEffect({
    workspaceDir: "/tmp/ws-bounds",
    transitionEventId: "evt-dup-1",
    patch,
  });
  assert.equal(prepReplay.status, "already_committed");
  assert.equal(prepReplay.revision, 2);
  assert.equal(
    Object.keys((await stateStore.getRecord("/tmp/ws-bounds")).pending_receipts).length,
    0,
  );

  // Re-preparing same event with conflicting patch is rejected
  const prepConflict = await stateStore.prepareEffect({
    workspaceDir: "/tmp/ws-bounds",
    transitionEventId: "evt-dup-1",
    patch: { type: "relocation", city: "上海" },
  });
  assert.equal(prepConflict.status, "rejected");
  assert.match(prepConflict.reason, /different patch_digest/);

  // Pending receipts stay bounded at MAX_PENDING_RECEIPTS
  for (let i = 0; i < MAX_PENDING_RECEIPTS + 10; i += 1) {
    now += 10;
    const p = await stateStore.prepareEffect({
      workspaceDir: "/tmp/ws-bounds",
      transitionEventId: `evt-pending-${i}`,
      patch: { type: "relocation", city: i % 2 ? "西安" : "南京" },
    });
    assert.equal(p.status, "prepared");
  }
  const afterPending = await stateStore.getRecord("/tmp/ws-bounds");
  assert.equal(Object.keys(afterPending.pending_receipts).length, MAX_PENDING_RECEIPTS);

  // Committed events stay bounded at MAX_COMMITTED_EVENTS
  for (let i = 0; i < MAX_COMMITTED_EVENTS + 15; i += 1) {
    now += 10;
    const ep = { type: "relocation", city: i % 2 ? "广州" : "上海" };
    const r = await stateStore.applyDirectEffect({
      workspaceDir: "/tmp/ws-bounds",
      transitionEventId: `evt-bound-${i}`,
      patch: ep,
      patchDigest: computePatchDigest(ep),
    });
    assert.equal(r.status, "committed");
  }
  const afterBounded = await stateStore.getRecord("/tmp/ws-bounds");
  assert.equal(Object.keys(afterBounded.committed_events).length, MAX_COMMITTED_EVENTS);
  assert.equal(afterBounded.committed_events["evt-dup-1"], undefined);
  const restarted = new PersonaStateStore(rawStore, { now: () => now });
  const replay = { workspaceDir: "/tmp/ws-bounds", transitionEventId: "evt-dup-1", patch };
  const oldPrepare = await restarted.prepareEffect({ ...replay, expectedRevision: 1 });
  assert.equal(oldPrepare.status, "already_committed");
  const oldCommit = await restarted.commitEffect({
    ...replay, receiptId: prep1.receipt_id, patchDigest: prep1.patch_digest,
  });
  assert.equal(oldCommit.idempotent, true);
  assert.equal(oldCommit.revision, 2);
  assert.equal(oldCommit.updated_at, commit1.updated_at);
  assert.equal(oldCommit.current_revision, afterBounded.revision);
  assert.equal(oldCommit.current_updated_at, afterBounded.updated_at);
  assert.deepEqual(oldCommit.contract, afterBounded.contract);
  assert.equal(oldPrepare.current_revision, afterBounded.revision);
  assert.equal(oldPrepare.current_updated_at, afterBounded.updated_at);
  const oldHook = await restarted.applyDirectEffect({ ...replay, patchDigest: prep1.patch_digest });
  assert.equal(oldHook.idempotent, true);
  assert.equal((await restarted.prepareEffect({ ...replay, patch: { ...patch, city: "新城" } })).status, "rejected");
  assert.deepEqual(await restarted.getRecord(replay.workspaceDir), afterBounded);

  const register = rawStore.register;
  rawStore.register = async () => { throw new Error("archive full"); };
  await assert.rejects(restarted.applyDirectEffect({
    ...replay, transitionEventId: "not-archived", patchDigest: prep1.patch_digest,
  }), /archive full/);
  rawStore.register = register;
  assert.deepEqual(await restarted.getRecord(replay.workspaceDir), afterBounded);
});

test("scope keys collapse native path aliases but keep agents and distinct paths isolated", () => {
  const stateStore = new PersonaStateStore(createInMemoryKeyedStoreV2());
  const windows = process.platform === "win32";
  const workspace = windows ? "C:\\Users\\Alice\\Workspace" : "/home/alice/Workspace";
  const aliases = windows
    ? ["C:\\Users\\Alice\\Workspace\\", "c:/users/alice/workspace", "C:/Users/Alice/tmp/../Workspace"]
    : ["/home/alice/Workspace/", "/home/alice/./Workspace", "/home/alice/tmp/../Workspace"];
  const key = stateStore.scopeKey(workspace, "main");
  for (const alias of aliases) assert.equal(stateStore.scopeKey(alias, "main"), key, alias);
  assert.notEqual(stateStore.scopeKey(workspace, "other"), key);
  assert.notEqual(stateStore.scopeKey(workspace + "-other", "main"), key);
  if (!windows) {
    assert.notEqual(stateStore.scopeKey("/home/alice/workspace", "main"), key);
    assert.notEqual(stateStore.scopeKey("/home/alice\\Workspace", "main"), key);
  }
});

test("prepareEffect, commitEffect, and applyDirectEffect enforce unmanaged, expectedRevision, expiry, correlation, and stale-revision guards", async () => {
  const rawStore = createInMemoryKeyedStoreV2();
  let now = Date.parse("2026-12-26T00:00:00.000Z");
  const stateStore = new PersonaStateStore(rawStore, { now: () => now });
  const ws = "/tmp/ws-guards";
  const patchA = { type: "relocation", city: "苏州" };
  const digestA = computePatchDigest(patchA);

  // Unmanaged workspace returns unavailable
  const unmPrep = await stateStore.prepareEffect({ workspaceDir: ws, transitionEventId: "e-unm", patch: patchA });
  assert.equal(unmPrep.status, "unavailable");
  assert.equal(unmPrep.reason, "managed_profile_required");
  const unmCommit = await stateStore.commitEffect({
    workspaceDir: ws,
    receiptId: "rcpt_missing",
    transitionEventId: "e-unm",
    patchDigest: digestA,
  });
  assert.equal(unmCommit.status, "unavailable");
  const unmDirect = await stateStore.applyDirectEffect({
    workspaceDir: ws,
    transitionEventId: "e-unm",
    patch: patchA,
    patchDigest: digestA,
  });
  assert.equal(unmDirect.status, "unavailable");

  const { contract, draftSnapshot } = sampleContract();
  await stateStore.commitInitialization({ workspaceDir: ws, agentId: "main", contract, draftSnapshot });

  // expectedRevision mismatch rejected
  const revMismatch = await stateStore.prepareEffect({
    workspaceDir: ws,
    transitionEventId: "e-rev",
    patch: patchA,
    expectedRevision: 99,
  });
  assert.equal(revMismatch.status, "rejected");
  assert.match(revMismatch.reason, /revision_mismatch/);

  // Expired receipt rejected
  const expPrep = await stateStore.prepareEffect({
    workspaceDir: ws,
    transitionEventId: "e-exp",
    patch: patchA,
    receiptTtlMs: 5000,
  });
  assert.equal(expPrep.status, "prepared");
  now += 6000;
  const expCommit = await stateStore.commitEffect({
    workspaceDir: ws,
    receiptId: expPrep.receipt_id,
    transitionEventId: "e-exp",
    patchDigest: expPrep.patch_digest,
  });
  assert.equal(expCommit.status, "rejected");
  assert.equal(expCommit.reason, "receipt_expired");

  // Correlation mismatch (wrong transitionEventId or wrong patchDigest)
  const corrPrep = await stateStore.prepareEffect({
    workspaceDir: ws,
    transitionEventId: "e-corr",
    patch: patchA,
    receiptTtlMs: 60000,
  });
  assert.equal(corrPrep.status, "prepared");
  const badEventCommit = await stateStore.commitEffect({
    workspaceDir: ws,
    receiptId: corrPrep.receipt_id,
    transitionEventId: "e-other",
    patchDigest: corrPrep.patch_digest,
  });
  assert.equal(badEventCommit.status, "rejected");
  assert.equal(badEventCommit.reason, "receipt_correlation_mismatch");
  const badDigestCommit = await stateStore.commitEffect({
    workspaceDir: ws,
    receiptId: corrPrep.receipt_id,
    transitionEventId: "e-corr",
    patchDigest: "sha256:deadbeef",
  });
  assert.equal(badDigestCommit.status, "rejected");
  assert.equal(badDigestCommit.reason, "receipt_correlation_mismatch");

  // Unknown receipt rejected
  const missingReceipt = await stateStore.commitEffect({
    workspaceDir: ws,
    receiptId: "rcpt_nonexistent",
    transitionEventId: "e-missing",
    patchDigest: digestA,
  });
  assert.equal(missingReceipt.status, "rejected");
  assert.equal(missingReceipt.reason, "receipt_not_found_or_consumed");

  // Stale revision: another event commits rev 2 -> corrPrep (prepared at rev 1) becomes revision_stale
  const patchB = { type: "career_change", occupation_style: "建筑摄影师" };
  const directOk = await stateStore.applyDirectEffect({
    workspaceDir: ws,
    transitionEventId: "e-direct-1",
    patch: patchB,
    patchDigest: computePatchDigest(patchB),
  });
  assert.equal(directOk.status, "committed");
  assert.equal(directOk.revision, 2);

  const staleCommit = await stateStore.commitEffect({
    workspaceDir: ws,
    receiptId: corrPrep.receipt_id,
    transitionEventId: "e-corr",
    patchDigest: corrPrep.patch_digest,
  });
  assert.equal(staleCommit.status, "rejected");
  assert.match(staleCommit.reason, /revision_stale/);

  // applyDirectEffect with duplicate event ID but conflicting patchDigest is rejected
  const conflictDirect = await stateStore.applyDirectEffect({
    workspaceDir: ws,
    transitionEventId: "e-direct-1",
    patch: patchA,
    patchDigest: digestA,
  });
  assert.equal(conflictDirect.status, "rejected");
  assert.match(conflictDirect.reason, /different patch_digest/);
});

for (const [section, field, type] of [
  ["identity", "common_zones", "living_environment_change"],
  ["appearance", "style_constraints", "appearance_style_shift"],
]) {
  test(`cannot empty ${field} via prepare, hook, or an older outstanding receipt`, async () => {
    const raw = createInMemoryKeyedStoreV2();
    const store = new PersonaStateStore(raw);
    const workspaceDir = "/tmp/ws-required-list";
    const { contract, draftSnapshot } = sampleContract();
    const { record } = await store.commitInitialization({ workspaceDir, contract, draftSnapshot });
    const patch = { type, [field + "_remove"]: contract[section][field] };
    const input = { workspaceDir, transitionEventId: "delete-all", patch, patchDigest: computePatchDigest(patch) };
    for (const result of [await store.prepareEffect(input), await store.applyDirectEffect(input)]) {
      assert.equal(result.status, "rejected");
      assert.match(result.reason, new RegExp(field));
    }
    const original = await store.getRecord(workspaceDir);
    assert.equal(original.revision, 1);
    assert.deepEqual(original.pending_receipts, {});
    assert.deepEqual(original.committed_events, {});
    original.pending_receipts.legacy = {
      receipt_id: "legacy", transition_event_id: input.transitionEventId,
      patch, patch_digest: input.patchDigest, expected_revision: 1,
      created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString(),
    };
    await raw.register(record.workspace_key, original);
    const retry = await new PersonaStateStore(raw).commitEffect({ ...input, receiptId: "legacy" });
    assert.equal(retry.status, "rejected");
    assert.match(retry.reason, new RegExp(field));
    assert.deepEqual(await store.getRecord(workspaceDir), original);

    const replacement = { ...patch, [field + "_add"]: ["replacement"] };
    const prepared = await store.prepareEffect({ ...input, patch: replacement });
    assert.equal(prepared.status, "prepared");
    const committed = await store.commitEffect({
      ...input, receiptId: prepared.receipt_id, patchDigest: prepared.patch_digest,
    });
    assert.equal(committed.status, "committed");
    assert.deepEqual(committed.contract[section][field], ["replacement"]);
    assert.equal(committed.current_revision, 2);
    assert.equal(committed.current_updated_at, committed.updated_at);
  });
}

test("legacy records with incomplete lists can still evolve and repair their data", async () => {
  const store = new PersonaStateStore(createInMemoryKeyedStoreV2());
  const workspaceDir = "/tmp/ws-legacy-lists";
  const { contract, draftSnapshot } = sampleContract();
  contract.identity.common_zones = [];
  contract.appearance.style_constraints = [];
  await store.adoptLegacyRecord({ workspaceDir, contract, draftSnapshot });
  for (const patch of [
    { type: "career_change", occupation_style: "artist" },
    { type: "living_environment_change", common_zones_add: ["studio"] },
    { type: "appearance_style_shift", style_constraints_add: ["linen"] },
  ]) {
    const committed = await store.applyDirectEffect({
      workspaceDir, transitionEventId: patch.type, patch, patchDigest: computePatchDigest(patch),
    });
    assert.equal(committed.status, "committed");
  }
  const current = await store.getRecord(workspaceDir);
  assert.deepEqual(current.contract.identity.common_zones, ["studio"]);
  assert.deepEqual(current.contract.appearance.style_constraints, ["linen"]);
});

test("a retained v2 record and v1 receipt work without a snapshot migration or digest rewrite", async () => {
  const raw = createInMemoryKeyedStoreV2();
  const workspaceDir = "/tmp/ws-v2-retained";
  const store = new PersonaStateStore(raw, { now: () => Date.parse("2026-12-26T12:00:00Z") });
  const key = store.scopeKey(workspaceDir);
  const legacyKey = key.replace("persona:", "snapshot:");
  const { contract, draftSnapshot } = sampleContract();
  const patch = { type: "durable_rhythm_change", windows: { sleep: [{ start: "00:30", end: "08:30" }] } };
  // Fixed v1 wire digest. A singleton array is normalized only after the receipt is verified.
  const digest = "sha256:64398ca56fe5b4992443deab49105b8767d9e0fdc2226ff51badcaba459a2217";
  const created = "2026-12-26T11:59:00Z";
  const receipt = {
    receipt_id: "saved", transition_event_id: "old-event", patch, patch_digest: digest,
    expected_revision: 3, created_at: created, expires_at: "2026-12-26T12:01:00Z",
  };
  await raw.register(legacyKey, draftSnapshot);
  await raw.register(key, {
    version: 2, workspace_key: key, workspace_dir: workspaceDir, agent_id: "main",
    managed: true, revision: 3, created_at: created, updated_at: created, contract,
    last_evolutions: {}, committed_events: {}, pending_receipts: { saved: receipt },
    projection_recovery: { profile_synced_revision: 3, identity_synced_revision: 1 },
  });
  const original = await raw.lookup(key);
  const multiline = { type: "relocation", city: "Paris\n- Avatar: other.png" };
  const unsafe = { ...receipt, patch: multiline, patch_digest: computePatchDigest(multiline) };
  await raw.register(key, { ...original, pending_receipts: { saved: unsafe } });
  const invalid = await store.commitEffect({
    workspaceDir, receiptId: "saved", transitionEventId: "old-event", patchDigest: unsafe.patch_digest,
  });
  assert.equal(invalid.status, "rejected");
  assert.equal((await raw.lookup(key)).revision, 3);
  await raw.register(key, original);
  const result = await store.commitEffect({
    workspaceDir, receiptId: "saved", transitionEventId: "old-event", patchDigest: digest,
  });
  assert.equal(result.status, "committed");
  assert.equal(result.revision, 4);
  assert.deepEqual(result.contract.world_rhythm_constraints.sleep, patch.windows.sleep[0]);
  const restart = new PersonaStateStore(raw);
  const replay = await restart.prepareEffect({ workspaceDir, transitionEventId: "old-event", patch });
  assert.equal(replay.status, "already_committed");
  assert.equal(replay.patch_digest, digest);
  assert.deepEqual(await restart.getDraftSnapshot(workspaceDir), draftSnapshot);
  const stored = await raw.lookup(key);
  assert.deepEqual(stored.pending_receipts, {});
  assert.equal(stored.version, 2);
  assert.equal("current_revision" in stored, false);
  assert.equal("current_updated_at" in stored, false);
  assert.deepEqual((await raw.entries()).map((item) => item.key), [key, legacyKey]);
});
