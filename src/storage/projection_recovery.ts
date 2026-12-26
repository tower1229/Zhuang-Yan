import type { StoredPersonaRecordV2, WorkspaceTarget } from "../types/persona_contract";

/** Records created before per-file recovery can still have an outstanding relocation. */
export function pendingLocation(record: StoredPersonaRecordV2) {
  const projection = record.projection_recovery;
  if (projection.pending_location) return projection.pending_location;
  const last = record.last_evolutions.relocation;
  if (last?.patch.type === "relocation" && last.revision > projection.identity_synced_revision) {
    return last.patch;
  }
  return undefined;
}

export type ProjectionOutcome = { synced: WorkspaceTarget } | { error: string; target?: WorkspaceTarget };

export function checkpointProjection(
  current: StoredPersonaRecordV2 | undefined,
  revision: number,
  outcome: ProjectionOutcome,
  now: number,
): StoredPersonaRecordV2 {
  if (!current || current.revision !== revision) {
    throw new Error("Persona revision changed during projection");
  }
  const next = structuredClone(current);
  const recovery = next.projection_recovery;
  if ("error" in outcome) {
    recovery.last_projection_error = outcome.error;
    if (outcome.target === "persona/PERSONA_PROFILE.md") recovery.pending_profile = true;
  } else {
    const target = outcome.synced;
    if (target === "persona/PERSONA_PROFILE.md") {
      recovery.profile_synced_revision = next.revision;
      delete recovery.pending_profile;
    }
    if (target === "IDENTITY.md") {
      recovery.identity_synced_revision = next.revision;
      delete recovery.pending_location;
    }
    const plan = next.pending_initialization;
    if (plan) {
      plan.remaining = plan.remaining.filter((name) => name !== target);
      if (target === "USER.md") plan.user_text = "";
      if (!plan.remaining.length) delete next.pending_initialization;
    }
    recovery.last_synced_at = new Date(now).toISOString();
    if (!next.pending_initialization && !pendingLocation(next) && !recovery.pending_profile &&
        recovery.profile_synced_revision === next.revision) {
      delete recovery.last_projection_error;
    }
  }
  return next;
}
