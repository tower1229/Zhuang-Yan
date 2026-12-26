import path from "node:path";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { parseClosenessPreference } from "../contracts/support_reception";
import { PERSONA_LIFECYCLE_EVENT_PROTOCOL } from "../plugin_metadata";
import { validateProfile } from "../quality/profile_validation";
import {
  draftDigest,
  listExistingWorkspaceTargets,
  planInitialization,
  readTextFileIfExists,
  resolveWorkspaceFilePath,
} from "../profile/workspace_files";
import { projectWorkspace } from "./workspace_projection";
import { LlmCompleteRuntimeLike, runPersonaQualityGate } from "../quality/quality_gate";
import type {
  CommitEffectResult,
  PersonaStateStore,
  PrepareEffectResult,
} from "../storage/persona_state_store";
import type {
  InterviewSessionState,
  PendingInitialization,
  PersonaContractV1,
  PersonaLifecycleEventV2,
  PersonaWorkspaceDraftFiles,
  StoredPersonaRecordV2,
} from "../types/persona_contract";

function buildPersonaLifecycleEvent(params: {
  action: "initialized" | "rebuilt";
  revision: number;
  workspaceDir: string;
  agentId: string;
  contract: PersonaContractV1;
}): PersonaLifecycleEventV2 {
  const { contract } = params;
  return {
    protocol: PERSONA_LIFECYCLE_EVENT_PROTOCOL,
    action: params.action,
    revision: params.revision,
    workspace_dir: path.resolve(params.workspaceDir),
    agent_id: params.agentId,
    ...(contract.identity.home_city ? { home_city: contract.identity.home_city } : {}),
    ...(contract.identity.home_country ? { home_country: contract.identity.home_country } : {}),
    ...(contract.identity.home_timezone ? { home_timezone: contract.identity.home_timezone } : {}),
    ...(contract.identity.base_environment
      ? { base_environment: contract.identity.base_environment }
      : {}),
    ...(contract.appearance.default_home_style
      ? { default_home_style: contract.appearance.default_home_style }
      : {}),
  };
}

export type SyncedCommitResponse =
  | {
      status: "committed";
      idempotent: boolean;
      revision: number;
      updated_at: string;
      current_revision: number;
      current_updated_at: string;
      contract: PersonaContractV1;
      synced_files: string[];
      projection_warning?: string;
    }
  | {
      status: "rejected" | "unavailable";
      revision?: number;
      reason: string;
    };

/**
 * Coordinates authoritative store writes with workspace file projections under a
 * single per-workspace KeyedAsyncQueue so concurrent evolutions can never overwrite
 * newer disk snapshots out of order.
 */
export class PersonaLifecycleService {
  readonly stateStore: PersonaStateStore;
  private readonly workspaceQueue: KeyedAsyncQueue;
  private readonly logger?: OpenClawPluginApi["logger"];

  constructor(deps: {
    stateStore: PersonaStateStore;
    workspaceQueue?: KeyedAsyncQueue;
    logger?: OpenClawPluginApi["logger"];
  }) {
    this.stateStore = deps.stateStore;
    this.workspaceQueue = deps.workspaceQueue ?? new KeyedAsyncQueue();
    this.logger = deps.logger;
  }

  scopeKey(workspaceDir: string, agentId: string): string {
    return this.stateStore.scopeKey(workspaceDir, agentId);
  }

  async getRecord(
    workspaceDir: string,
    agentId = "main",
  ): Promise<StoredPersonaRecordV2 | undefined> {
    return this.stateStore.getRecord(workspaceDir, agentId);
  }

  async prepareEffect(params: {
    workspaceDir: string;
    agentId?: string;
    transitionEventId: string;
    patch: unknown;
    expectedRevision?: number;
    receiptTtlMs?: number;
  }): Promise<PrepareEffectResult> {
    return this.stateStore.prepareEffect(params);
  }

  private async syncCommittedMutation(
    workspaceDir: string,
    result: CommitEffectResult,
    sourceLabel: string,
  ): Promise<SyncedCommitResponse> {
    if (result.status !== "committed") {
      return result;
    }
    const projection = await projectWorkspace(this.stateStore, workspaceDir, result.record);
    if (projection.projection_warning) {
      this.logger?.warn?.(`${sourceLabel} projection sync failed: ${projection.projection_warning}`);
    }
    return {
      status: "committed",
      idempotent: result.idempotent,
      revision: result.revision,
      updated_at: result.updated_at,
      current_revision: result.current_revision,
      current_updated_at: result.current_updated_at,
      contract: result.contract,
      ...projection,
    };
  }

  async commitReceiptAndSync(params: {
    workspaceDir: string;
    agentId?: string;
    receiptId: string;
    transitionEventId: string;
    patchDigest: string;
  }): Promise<SyncedCommitResponse> {
    const agentId = params.agentId || "main";
    return this.workspaceQueue.enqueue(this.scopeKey(params.workspaceDir, agentId), async () => {
      const result = await this.stateStore.commitEffect(params);
      return this.syncCommittedMutation(
        params.workspaceDir,
        result,
        "persona.effect.commit",
      );
    });
  }

  async applyDirectEffectAndSync(params: {
    workspaceDir: string;
    agentId?: string;
    transitionEventId: string;
    patch: unknown;
    patchDigest: string;
  }): Promise<SyncedCommitResponse> {
    const agentId = params.agentId || "main";
    return this.workspaceQueue.enqueue(this.scopeKey(params.workspaceDir, agentId), async () => {
      const result = await this.stateStore.applyDirectEffect(params);
      return this.syncCommittedMutation(
        params.workspaceDir,
        result,
        "persona.after_tool_call",
      );
    });
  }

  async commitOrRebuildProfile(params: {
    workspaceDir: string;
    agentId: string;
    sessionKey: string;
    isRebuild: boolean;
    files: PersonaWorkspaceDraftFiles;
    interview: InterviewSessionState;
    llmRuntime?: LlmCompleteRuntimeLike;
    enableLlmQualityReview: boolean;
    llmReviewTimeoutMs: number;
  }): Promise<Record<string, unknown>> {
    const { workspaceDir, agentId, isRebuild, files } = params;

    return this.workspaceQueue.enqueue(this.scopeKey(workspaceDir, agentId), async () => {
      const current = await this.getRecord(workspaceDir, agentId);
      const mode = isRebuild ? "rebuild" : "init";
      if (current?.pending_initialization) {
        const plan = current.pending_initialization;
        if (plan.interview.id !== params.interview.interview_id ||
            plan.mode !== mode || plan.draft_digest !== draftDigest(files)) {
          return { ok: false, code: "projection_pending", reason: "Retry the approved draft or run /persona recover." };
        }
        return this.finishInitialization(workspaceDir, current);
      }
      if (current?.managed && !isRebuild) return { ok: false, code: "already_managed" };

      const checkTargets = () => {
        const newTargets = listExistingWorkspaceTargets(workspaceDir)
          .filter((name) => !params.interview.existing_targets.includes(name));
        if (newTargets.length) {
          return {
            ok: false, code: "overwrite_confirmation_required", new_targets: newTargets,
            reason: "Restart the interview and confirm the updated overwrite scope.",
          };
        }
      };
      const unconfirmed = checkTargets();
      if (unconfirmed) return unconfirmed;

      let previousSnapshot = isRebuild && current
        ? await this.stateStore.snapshotForRecord(current)
        : undefined;

      if (isRebuild && !previousSnapshot) {
        const diskProfile = readTextFileIfExists(
          resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md"),
        );
        const diskSoul = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "SOUL.md"));
        const diskMemory = readTextFileIfExists(
          resolveWorkspaceFilePath(workspaceDir, "MEMORY.md"),
        );
        if (diskProfile || diskSoul || diskMemory) {
          previousSnapshot = {
            profile_text: diskProfile ?? "",
            soul_text: diskSoul ?? "",
            memory_text: diskMemory ?? "",
          };
        }
      }

      const gate = await runPersonaQualityGate({
        files,
        previousSnapshot,
        interview: params.interview,
        isRebuild,
        llmRuntime: params.llmRuntime,
        enableLlmQualityReview: params.enableLlmQualityReview,
        llmReviewTimeoutMs: params.llmReviewTimeoutMs,
        agentId,
      });

      if (!gate.ok || !gate.contract) {
        return {
          ok: false,
          code: "quality_gate_failed",
          errors: gate.errors,
          warnings: gate.warnings,
          llm_reviewed: gate.llm_reviewed,
        };
      }

      // The optional model review may have yielded while new files appeared.
      const changed = checkTargets();
      if (changed) return changed;

      const write = {
        workspaceDir,
        agentId,
        contract: gate.contract,
        projection: planInitialization(workspaceDir, files, mode, {
          session_key: params.sessionKey,
          id: params.interview.interview_id,
        }),
        draftSnapshot: {
          profile_text: files["persona/PERSONA_PROFILE.md"],
          soul_text: files["SOUL.md"],
          memory_text: files["MEMORY.md"],
        },
      };
      const result = isRebuild
        ? await this.stateStore.rebuildManagedRecord(write)
        : await this.stateStore.commitInitialization(write);
      if (!result.ok) return result;
      return {
        ...await this.finishInitialization(workspaceDir, result.record),
        warnings: gate.warnings,
        llm_reviewed: gate.llm_reviewed,
      };
    });
  }

  private async finishInitialization(workspaceDir: string, record: StoredPersonaRecordV2) {
    const projection = await projectWorkspace(this.stateStore, workspaceDir, record);
    if (projection.projection_warning) {
      return { ok: false, code: "projection_pending", revision: record.revision, ...projection };
    }
    const isRebuild = record.pending_initialization?.mode === "rebuild";
    return {
      ok: true,
      mode: isRebuild ? "rebuild" : "initialization",
      revision: record.revision,
      updated_at: record.updated_at,
      written_files: projection.synced_files,
      lifecycle_event: buildPersonaLifecycleEvent({
        action: isRebuild ? "rebuilt" : "initialized",
        revision: record.revision,
        workspaceDir,
        agentId: record.agent_id,
        contract: record.contract,
      }),
    };
  }

  async recover(workspaceDir: string, agentId: string): Promise<{
    response: Record<string, unknown>;
    completedInterview?: PendingInitialization["interview"];
  }> {
    return this.workspaceQueue.enqueue(this.scopeKey(workspaceDir, agentId), async () => {
      const record = await this.getRecord(workspaceDir, agentId);
      if (!record?.managed) return { response: { ok: false, reason: "managed_profile_required" } };
      if (record.pending_initialization) {
        const response = await this.finishInitialization(workspaceDir, record);
        return {
          response,
          completedInterview: response.ok ? record.pending_initialization.interview : undefined,
        };
      }
      const projection = await projectWorkspace(this.stateStore, workspaceDir, record);
      return { response: { ok: !projection.projection_warning, revision: record.revision, ...projection } };
    });
  }

  /**
   * One-time safe migration of an existing legacy v1.2.0 `persona/PERSONA_PROFILE.md`
   * into v2 managed `openKeyedStoreV2` state without touching SOUL.md, MEMORY.md, USER.md,
   * or IDENTITY.md.
   */
  async adoptLegacyWorkspaceProfile(params: {
    workspaceDir: string;
    agentId?: string;
    dryRun?: boolean;
    syncProfileMarkdown?: boolean;
  }): Promise<Record<string, unknown>> {
    const { workspaceDir } = params;
    const agentId = params.agentId || "main";

    return this.workspaceQueue.enqueue(this.scopeKey(workspaceDir, agentId), async () => {
      const existing = await this.stateStore.getRecord(workspaceDir, agentId);
      if (existing?.managed) {
        return {
          ok: false,
          code: "already_managed",
          revision: existing.revision,
          reason:
            "Workspace already has a managed persona profile; use /persona status or /persona export --sync.",
        };
      }

      const profilePath = resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md");
      const rawProfile = readTextFileIfExists(profilePath);
      if (!rawProfile || !rawProfile.trim()) {
        return {
          ok: false,
          code: "profile_not_found",
          reason: "persona/PERSONA_PROFILE.md not found or empty in workspace.",
        };
      }

      const { contract, errors, parseWarnings } = validateProfile(rawProfile, "legacy");
      if (!contract.soul.closeness_preference) {
        const userText = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "USER.md"));
        const match = userText?.match(/-\s*closeness_preference:\s*([a-z_]+)/i);
        const fromUser = parseClosenessPreference(match?.[1]);
        if (fromUser) {
          contract.soul.closeness_preference = fromUser;
        }
      }

      if (errors.length > 0) {
        return {
          ok: false,
          code: "invalid_legacy_profile",
          errors,
          parse_warnings: parseWarnings,
        };
      }
      if (params.dryRun) {
        return {
          ok: true,
          dry_run: true,
          action: "adopt_preview",
          workspace_dir: path.resolve(workspaceDir),
          agent_id: agentId,
          parse_warnings: parseWarnings,
          contract,
        };
      }

      const diskSoul = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "SOUL.md")) ?? "";
      const diskMemory =
        readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "MEMORY.md")) ?? "";

      const writeRes = await this.stateStore.adoptLegacyRecord({
        workspaceDir,
        agentId,
        contract,
        syncProfileMarkdown: params.syncProfileMarkdown,
        draftSnapshot: {
          profile_text: rawProfile,
          soul_text: diskSoul,
          memory_text: diskMemory,
        },
      });
      if (!writeRes.ok) {
        return writeRes;
      }

      if (params.syncProfileMarkdown) {
        const projection = await projectWorkspace(this.stateStore, workspaceDir, writeRes.record);
        if (projection.projection_warning) {
          return { ok: false, code: "projection_pending", revision: writeRes.revision, ...projection };
        }
      }

      return {
        ok: true,
        dry_run: false,
        action: "adopted",
        revision: writeRes.revision,
        updated_at: writeRes.updated_at,
        workspace_dir: path.resolve(workspaceDir),
        agent_id: agentId,
        synced_profile_markdown: Boolean(params.syncProfileMarkdown),
        untouched_files: ["SOUL.md", "MEMORY.md", "USER.md", "IDENTITY.md"],
        parse_warnings: parseWarnings,
        contract: writeRes.record.contract,
      };
    });
  }

  async exportProfileMarkdownAndSync(
    workspaceDir: string,
    agentId = "main",
  ): Promise<{ ok: true; revision: number; updated_at: string; contract: PersonaContractV1 } | { ok: false; reason: string }> {
    return this.workspaceQueue.enqueue(this.scopeKey(workspaceDir, agentId), async () => {
      const record = await this.stateStore.getRecord(workspaceDir, agentId);
      if (!record?.managed) {
        return { ok: false, reason: "managed_profile_required" };
      }
      if (record.pending_initialization) return { ok: false, reason: "projection_pending" };
      const projection = await projectWorkspace(this.stateStore, workspaceDir, record, true);
      if (projection.projection_warning) return { ok: false, reason: projection.projection_warning };
      return {
        ok: true,
        revision: record.revision,
        updated_at: record.updated_at,
        contract: record.contract,
      };
    });
  }
}
