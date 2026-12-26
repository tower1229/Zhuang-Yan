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

function createInMemoryCasStore() {
  return createInMemoryKeyedStoreV2();
}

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

test("separate snapshot key keeps StoredPersonaRecordV2 compact and JSON-clean", async () => {
  const rawStore = createInMemoryCasStore();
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
  assert.ok(await rawStore.lookup(snapshotKey));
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
  assert.equal((await stateStore.getDraftSnapshot("/tmp/ws-snapshot", "main")).profile_text, "p2");
});

test("CAS concurrency serializes 20 parallel direct evolutions with zero lost updates", async () => {
  const rawStore = createInMemoryCasStore();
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
      const patch = { type: "relocation", city: `City-${i + 1}` };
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
  const rawStore = createInMemoryCasStore();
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
      patch: { type: "relocation", city: `PendingCity-${i}` },
    });
    assert.equal(p.status, "prepared");
  }
  const afterPending = await stateStore.getRecord("/tmp/ws-bounds");
  assert.equal(Object.keys(afterPending.pending_receipts).length, MAX_PENDING_RECEIPTS);

  // Committed events stay bounded at MAX_COMMITTED_EVENTS
  for (let i = 0; i < MAX_COMMITTED_EVENTS + 15; i += 1) {
    now += 10;
    const ep = { type: "relocation", city: `BoundCity-${i}` };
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
});

test("Windows path variants normalize to the exact same scopeKey", () => {
  const stateStore = new PersonaStateStore(createInMemoryCasStore());
  const k1 = stateStore.scopeKey("C:\\Users\\Alice\\Workspace\\", "main");
  const k2 = stateStore.scopeKey("c:/users/alice/workspace", "main");
  const k3 = stateStore.scopeKey("C:\\Users\\Alice\\Workspace", "main");
  assert.equal(k1, k2);
  assert.equal(k2, k3);
});

test("prepareEffect, commitEffect, and applyDirectEffect enforce unmanaged, expectedRevision, expiry, correlation, and stale-revision guards", async () => {
  const rawStore = createInMemoryCasStore();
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
