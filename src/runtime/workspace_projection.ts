import { setTimeout as delay } from "node:timers/promises";
import {
  writeInitializationTarget,
  writeProfile,
  writeRelocation,
} from "../profile/workspace_files";
import { pendingLocation } from "../storage/projection_recovery";
import type { PersonaStateStore } from "../storage/persona_state_store";
import type { StoredPersonaRecordV2, WorkspaceTarget } from "../types/persona_contract";

const TRANSIENT_FILE_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

// Yield during transient Windows file locks while keeping this workspace queued.
// Checkpoint only the successful write, never a failed attempt.
async function writeWithRetry(write: () => void): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      write();
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (attempt >= 4 || !code || !TRANSIENT_FILE_CODES.has(code)) throw error;
      await delay(10 * attempt);
    }
  }
}

export interface ProjectionResult {
  synced_files: WorkspaceTarget[];
  projection_warning?: string;
}

/** Must run inside PersonaLifecycleService's workspace queue. Only pending files are retried. */
export async function projectWorkspace(
  store: PersonaStateStore,
  workspaceDir: string,
  record: StoredPersonaRecordV2,
  forceProfile = false,
): Promise<ProjectionResult> {
  const synced: WorkspaceTarget[] = [];
  let target: WorkspaceTarget | undefined;
  const checkpoint = async (syncedFile: WorkspaceTarget) => {
    await store.checkpointProjection(record, { synced: syncedFile });
    synced.push(syncedFile);
  };
  try {
    const plan = record.pending_initialization;
    if (plan) {
      const snapshot = await store.snapshotForRecord(record);
      if (!snapshot) throw new Error("Missing persona draft snapshot");
      for (const file of plan.remaining) {
        target = file;
        await writeWithRetry(() => writeInitializationTarget(workspaceDir, file, record, snapshot, plan));
        await checkpoint(file);
      }
    } else {
      const recovery = record.projection_recovery;
      if (forceProfile || recovery.pending_profile || recovery.profile_synced_revision < record.revision) {
        target = "persona/PERSONA_PROFILE.md";
        await writeWithRetry(() => writeProfile(workspaceDir, record));
        await checkpoint(target);
      }
      const location = pendingLocation(record);
      if (location) {
        target = "IDENTITY.md";
        await writeWithRetry(() => writeRelocation(workspaceDir, location));
        await checkpoint(target);
      }
    }
    return { synced_files: synced };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await store.checkpointProjection(record, { error: message, target });
    } catch (checkpointError) {
      // The previous durable checkpoint still identifies the first unfinished file.
      return {
        synced_files: synced,
        projection_warning: `${message}. Could not record projection error: ${String(checkpointError)}`,
      };
    }
    return { synced_files: synced, projection_warning: message };
  }
}
