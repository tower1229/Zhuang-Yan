import type { InterviewStateManager } from "../interview/interview_state";
import { PERSONA_PLUGIN_ID, PERSONA_PLUGIN_VERSION } from "../plugin_metadata";
import { inspectWorkspaceFiles } from "../profile/workspace_files";
import { pendingLocation } from "../storage/projection_recovery";
import type { PersonaLifecycleService } from "./persona_lifecycle_service";

export async function buildPersonaDoctorReport(params: {
  workspaceDir: string;
  agentId: string;
  lifecycleService: PersonaLifecycleService;
  interviewManager: InterviewStateManager;
  sessionKey: string;
}): Promise<Record<string, unknown>> {
  let record;
  let interview;
  try {
    [record, interview] = await Promise.all([
      params.lifecycleService.getRecord(params.workspaceDir, params.agentId),
      params.interviewManager.getState(params.sessionKey),
    ]);
  } catch {
    return {
      plugin: PERSONA_PLUGIN_ID, version: PERSONA_PLUGIN_VERSION, healthy: false,
      code: "persona_storage_unavailable",
      issues: ["Cannot read retained persona storage. Restore openKeyedStoreV2 before writing."],
    };
  }
  const files = inspectWorkspaceFiles(params.workspaceDir);
  const profileFile = files.find((f) => f.path === "persona/PERSONA_PROFILE.md");
  const issues: string[] = [];

  if (!record?.managed) {
    issues.push(
      profileFile?.exists
        ? "Unmanaged workspace profile detected; run /persona adopt --dry-run then /persona adopt (or /persona adopt --sync) to safely upgrade existing persona/PERSONA_PROFILE.md into v2 managed state without losing settings, or run /persona init --rebuild to start fresh."
        : "No managed persona profile found; run /persona init or request persona initialization.",
    );
  } else {
    if (record.pending_initialization) {
      issues.push(`Initialization incomplete. Run /persona recover for: ${record.pending_initialization.remaining.join(", ")}`);
    }
    if (pendingLocation(record)) {
      issues.push("IDENTITY.md location update pending. Run /persona recover.");
    }
    if (!record.pending_initialization && !profileFile?.exists) {
      issues.push("persona/PERSONA_PROFILE.md is missing on disk; run /persona export --sync to re-export.");
    }
    if (record.projection_recovery.last_projection_error) {
      issues.push(`Last projection sync error: ${record.projection_recovery.last_projection_error}`);
    }
    if (!record.pending_initialization && record.projection_recovery.pending_profile) {
      issues.push("persona/PERSONA_PROFILE.md sync pending. Run /persona recover.");
    } else if (!record.pending_initialization && record.projection_recovery.profile_synced_revision < record.revision) {
      issues.push(
        `persona/PERSONA_PROFILE.md projection revision (${record.projection_recovery.profile_synced_revision}) trails authoritative revision (${record.revision}); run /persona export --sync.`,
      );
    }
  }

  return {
    plugin: PERSONA_PLUGIN_ID,
    version: PERSONA_PLUGIN_VERSION,
    healthy: Boolean(record?.managed) && issues.length === 0,
    managed: Boolean(record?.managed),
    revision: record?.revision ?? 0,
    updated_at: record?.updated_at ?? null,
    approval: interview?.workspace_key === params.lifecycleService.scopeKey(params.workspaceDir, params.agentId)
      ? interview?.approval?.status ?? null : null,
    pending_receipts: record ? Object.keys(record.pending_receipts).length : 0,
    projection_recovery: record?.projection_recovery ?? null,
    workspace_files: files,
    notes: [
      "Normal evolution leaves MEMORY.md, USER.md, SOUL.md and external identity fields untouched.",
    ],
    issues,
  };
}
