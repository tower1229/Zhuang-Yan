import { draftDigest, listExistingWorkspaceTargets, readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import { checkSampleBaseline } from "../sampling/persona_sample";
import { runPersonaQualityGate, type LlmCompleteRuntimeLike } from "../quality/quality_gate";
import type { PersonaStateStore } from "../storage/persona_state_store";
import type { InterviewSessionState, PersonaWorkspaceDraftFiles } from "../types/persona_contract";

export interface DraftRequest {
  llmRuntime?: LlmCompleteRuntimeLike;
  enableLlmQualityReview?: boolean;
  llmReviewTimeoutMs?: number;
  workspaceDir: string;
  agentId: string;
  sessionKey: string;
  isRebuild: boolean;
  files: PersonaWorkspaceDraftFiles;
  interview: InterviewSessionState;
}

function checkTargets({ workspaceDir, interview }: DraftRequest) {
  const newTargets = listExistingWorkspaceTargets(workspaceDir)
    .filter((name) => !interview.existing_targets.includes(name));
  if (newTargets.length) {
    return {
      ok: false, code: "overwrite_confirmation_required", new_targets: newTargets,
      reason: "Restart the interview and confirm the updated overwrite scope.",
    } as const;
  }
}

// Called under the workspace queue, both before approval and immediately before writing.
export async function reviewDraft(
  store: PersonaStateStore,
  request: DraftRequest,
) {
  const { workspaceDir, agentId, isRebuild, files, interview, sessionKey } = request;
  const current = await store.getRecord(workspaceDir, agentId);
  const mode = isRebuild ? "rebuild" : "init";
  const plan = current?.pending_initialization;
  if (current && plan) {
    if (plan.interview.id !== interview.interview_id || plan.interview.session_key !== sessionKey ||
        plan.mode !== mode || plan.draft_digest !== draftDigest(files)) {
      return { ok: false, code: "projection_pending", reason: "Retry the approved draft or run /persona recover." } as const;
    }
    return { ok: true, kind: "resume", record: current } as const;
  }
  if (current?.managed && !isRebuild) return { ok: false, code: "already_managed" } as const;
  if (!interview.sample) {
    return { ok: false, code: "sample_required", reason: "Call persona_interview_advance status before drafting." } as const;
  }
  const stale = checkSampleBaseline(interview.sample, current);
  if (stale) return stale;
  const unconfirmed = checkTargets(request);
  if (unconfirmed) return unconfirmed;

  let previousSnapshot = isRebuild && current ? await store.snapshotForRecord(current) : undefined;
  if (isRebuild && !previousSnapshot) {
    const read = (name: string) => readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, name)) ?? "";
    previousSnapshot = {
      profile_text: read("persona/PERSONA_PROFILE.md"),
      soul_text: read("SOUL.md"),
      memory_text: read("MEMORY.md"),
    };
  }
  const existingUserText = interview.existing_targets.includes("USER.md")
    ? readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "USER.md"))
    : undefined;
  const gate = await runPersonaQualityGate({
    files, previousSnapshot, interview, existingUserText, isRebuild, agentId,
    llmRuntime: request.llmRuntime,
    enableLlmQualityReview: request.enableLlmQualityReview,
    llmReviewTimeoutMs: request.llmReviewTimeoutMs,
  });
  if (!gate.ok || !gate.contract) {
    return {
      ok: false, code: "quality_gate_failed", errors: gate.errors, warnings: gate.warnings,
      llm_reviewed: gate.llm_reviewed,
    } as const;
  }
  if (isRebuild) {
    const card = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "IDENTITY.md"));
    if (card && /^-\s*(?:\*\*)?(?:Appearance|Avatar):(?:\*\*)?[ \t]*\S/im.test(card)) {
      gate.warnings.push(interview.interview_language === "zh"
        ? "已保留第三方外观或头像字段，请核对与新人格的外观是否一致。"
        : "External Appearance or Avatar preserved. Check visual consistency with the new persona.");
    }
  }
  // A new file may have appeared while awaiting the snapshot or model review.
  return checkTargets(request) ?? {
    ok: true, kind: "draft", mode, gate: { ...gate, contract: gate.contract },
  } as const;
}
