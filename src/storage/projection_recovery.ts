import { LEGACY_TARGETS, type StoredPersonaRecordV2, type WorkspaceTarget } from "../types/persona_contract";

export function hasPending(record?: StoredPersonaRecordV2) {
  if (!record) return false;
  const p = record.projection_recovery;
  const relocation = record.last_evolutions.relocation;
  return !!(record.pending_initialization || p.plan || p.pending_location || p.pending_profile ||
    (record.managed && p.profile_synced_revision < record.revision) ||
    (relocation && relocation.revision > p.identity_synced_revision));
}

/** Old ordinary projections had no per-file digests. Require one reviewed replacement plan. */
export function legacyTargets(record: StoredPersonaRecordV2): WorkspaceTarget[] {
  if (record.projection_recovery.plan || !record.managed) return [];
  const prior = record.pending_initialization;
  if (prior) {
    if (!prior.interview?.id || !prior.interview.session_key || !["init", "rebuild"].includes(prior.mode) ||
        !/^[a-f0-9]{64}$/.test(prior.draft_digest) || !Array.isArray(prior.remaining)) return [];
    let position = -1;
    for (const name of prior.remaining) {
      const index = LEGACY_TARGETS.indexOf(name);
      if (index <= position) return [];
      position = index;
    }
    return prior.remaining;
  }
  const p = record.projection_recovery;
  const targets: ("persona/PERSONA_PROFILE.md" | "IDENTITY.md")[] = [];
  if (p.pending_profile || p.profile_synced_revision < record.revision) targets.push("persona/PERSONA_PROFILE.md");
  if (p.pending_location || (record.last_evolutions.relocation?.revision ?? 0) > p.identity_synced_revision) {
    targets.push("IDENTITY.md");
  }
  return targets;
}

/** A renewed approval may only narrow the remaining v2 effects. */
export function legacySelection(record: StoredPersonaRecordV2, keepSoul: boolean) {
  const names = legacyTargets(record);
  const targets = names.filter(name => name !== "MEMORY.md" && name !== "USER.md")
    .filter(name => !keepSoul || name !== "SOUL.md");
  const receipt = record.projection_recovery.last_receipt;
  const keptBefore = receipt?.kind === "v2" && receipt.id === record.pending_initialization?.draft_digest
    ? receipt.retained ?? [] : [];
  const retained = [...keptBefore, ...names.filter(name =>
    name === "MEMORY.md" || name === "USER.md" || (name === "SOUL.md" && keepSoul))];
  return { targets, retained };
}
