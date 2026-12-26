import path from "node:path";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { validateWorldRhythmConstraints } from "../contracts/patch_validator";
import { PERSONA_LIFECYCLE_EVENT_PROTOCOL } from "../plugin_metadata";
import {
  buildPersonaContractFromProfile,
  parseClosenessPreference,
  parsePersonaProfileMarkdown,
  parseWorldRhythmConstraintsText,
  renderPersonaProfileMarkdown,
  REQUIRED_PROFILE_SECTIONS,
} from "../profile/profile_markdown";
import {
  atomicWriteTextFile,
  isWorkspaceAvatarMissing,
  readTextFileIfExists,
  resolveWorkspaceFilePath,
  syncEvolutionWorkspaceFiles,
  writeInitializationWorkspaceFiles,
} from "../profile/workspace_files";
import { LlmCompleteRuntimeLike, runPersonaQualityGate } from "../quality/quality_gate";
import type {
  CommitEffectResult,
  PersonaStateStore,
  PrepareEffectResult,
} from "../storage/persona_state_store";
import type {
  AvatarPromptSeed,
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
  avatarMissing: boolean;
}): PersonaLifecycleEventV2 {
  const { contract } = params;
  const aestheticBias = contract.soul.aesthetic_bias ?? contract.rich?.aesthetic_bias;
  const avatarPromptSeed: AvatarPromptSeed = {
    ...(contract.rich?.display_name ? { display_name: contract.rich.display_name } : {}),
    ...(contract.rich?.age ? { age: contract.rich.age } : {}),
    ...(contract.rich?.gender ? { gender: contract.rich.gender } : {}),
    ...(contract.rich?.life_stage ? { life_stage: contract.rich.life_stage } : {}),
    ...(aestheticBias ? { aesthetic_bias: aestheticBias } : {}),
    ...(contract.appearance.default_outing_style
      ? { default_outing_style: contract.appearance.default_outing_style }
      : {}),
    ...(contract.identity.base_environment
      ? { base_environment: contract.identity.base_environment }
      : {}),
    ...(contract.identity.home_city ? { home_city: contract.identity.home_city } : {}),
  };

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
    avatar_missing: params.avatarMissing,
    avatar_prompt_seed: avatarPromptSeed,
  };
}

export type SyncedCommitResponse =
  | {
      status: "committed";
      idempotent: boolean;
      revision: number;
      updated_at: string;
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

  private queueKey(workspaceDir: string, agentId: string): string {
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
    agentId: string,
    result: CommitEffectResult,
    sourceLabel: string,
  ): Promise<SyncedCommitResponse> {
    if (result.status !== "committed") {
      return result;
    }
    if (result.idempotent) {
      return {
        status: "committed",
        idempotent: true,
        revision: result.revision,
        updated_at: result.updated_at,
        contract: result.contract,
        synced_files: [],
      };
    }

    let syncedFiles: string[] = [];
    try {
      syncedFiles = syncEvolutionWorkspaceFiles({
        workspaceDir,
        contract: result.contract,
        patch: result.patch,
        revision: result.revision,
        updatedAt: result.updated_at,
      });
      await this.stateStore.recordProjectionRecovery({
        workspaceDir,
        agentId,
        profileSyncedRevision: result.revision,
        identitySyncedRevision: syncedFiles.includes("IDENTITY.md")
          ? result.revision
          : result.record.projection_recovery.identity_synced_revision,
        lastError: undefined,
      });
      return {
        status: "committed",
        idempotent: false,
        revision: result.revision,
        updated_at: result.updated_at,
        contract: result.contract,
        synced_files: syncedFiles,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger?.warn?.(`${sourceLabel} projection sync failed: ${message}`);
      await this.stateStore.recordProjectionRecovery({
        workspaceDir,
        agentId,
        lastError: message,
      });
      return {
        status: "committed",
        idempotent: false,
        revision: result.revision,
        updated_at: result.updated_at,
        contract: result.contract,
        synced_files: syncedFiles,
        projection_warning: message,
      };
    }
  }

  async commitReceiptAndSync(params: {
    workspaceDir: string;
    agentId?: string;
    receiptId: string;
    transitionEventId: string;
    patchDigest: string;
  }): Promise<SyncedCommitResponse> {
    const agentId = params.agentId || "main";
    return this.workspaceQueue.enqueue(this.queueKey(params.workspaceDir, agentId), async () => {
      const result = await this.stateStore.commitEffect(params);
      return this.syncCommittedMutation(
        params.workspaceDir,
        agentId,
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
    return this.workspaceQueue.enqueue(this.queueKey(params.workspaceDir, agentId), async () => {
      const result = await this.stateStore.applyDirectEffect(params);
      return this.syncCommittedMutation(
        params.workspaceDir,
        agentId,
        result,
        "persona.after_tool_call",
      );
    });
  }

  async commitOrRebuildProfile(params: {
    workspaceDir: string;
    agentId: string;
    isRebuild: boolean;
    files: PersonaWorkspaceDraftFiles;
    llmRuntime?: LlmCompleteRuntimeLike;
    enableLlmQualityReview: boolean;
    llmReviewTimeoutMs: number;
  }): Promise<Record<string, unknown>> {
    const { workspaceDir, agentId, isRebuild, files } = params;

    return this.workspaceQueue.enqueue(this.queueKey(workspaceDir, agentId), async () => {
      let previousSnapshot = isRebuild
        ? await this.stateStore.getDraftSnapshot(workspaceDir, agentId)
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

      const draftSnapshot = {
        profile_text: files["persona/PERSONA_PROFILE.md"],
        soul_text: files["SOUL.md"],
        memory_text: files["MEMORY.md"],
      };

      const writeRes = isRebuild
        ? await this.stateStore.rebuildManagedRecord({
            workspaceDir,
            agentId,
            contract: gate.contract,
            draftSnapshot,
          })
        : await this.stateStore.commitInitialization({
            workspaceDir,
            agentId,
            contract: gate.contract,
            draftSnapshot,
          });

      if (!writeRes.ok) {
        return writeRes;
      }

      const writtenFiles = writeInitializationWorkspaceFiles({
        workspaceDir,
        files,
        contract: writeRes.record.contract,
        revision: writeRes.revision,
        updatedAt: writeRes.updated_at,
      });

      await this.stateStore.recordProjectionRecovery({
        workspaceDir,
        agentId,
        profileSyncedRevision: writeRes.revision,
        identitySyncedRevision: writeRes.revision,
        lastError: undefined,
      });

      const avatarMissing = isWorkspaceAvatarMissing(workspaceDir);
      const lifecycleEvent = buildPersonaLifecycleEvent({
        action: isRebuild ? "rebuilt" : "initialized",
        revision: writeRes.revision,
        workspaceDir,
        agentId,
        contract: writeRes.record.contract,
        avatarMissing,
      });

      return {
        ok: true,
        mode: isRebuild ? "rebuild" : "initialization",
        revision: writeRes.revision,
        updated_at: writeRes.updated_at,
        written_files: writtenFiles,
        warnings: gate.warnings,
        llm_reviewed: gate.llm_reviewed,
        lifecycle_event: lifecycleEvent,
      };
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

    return this.workspaceQueue.enqueue(this.queueKey(workspaceDir, agentId), async () => {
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

      const parsed = parsePersonaProfileMarkdown(rawProfile);
      const errors: string[] = [];
      for (const section of REQUIRED_PROFILE_SECTIONS) {
        if (!parsed.sections[section]) {
          errors.push(`Missing required section: ${section}`);
        }
      }
      if (parsed.has_legacy_constraint_headings) {
        errors.push(
          'Constraint Rules must use "- must:" / "- should:" / "- avoid:" instead of "### must" subheadings',
        );
      }
      if (parsed.raw_world_rhythm_constraints) {
        const parsedRhythm = parseWorldRhythmConstraintsText(parsed.raw_world_rhythm_constraints);
        if (!parsedRhythm) {
          errors.push("Invalid world_rhythm_constraints block");
        } else {
          const check = validateWorldRhythmConstraints(parsedRhythm);
          if (!check.ok) errors.push(`Invalid world_rhythm_constraints: ${check.reason}`);
        }
      }

      const contract = buildPersonaContractFromProfile(parsed);
      if (!contract.soul.closeness_preference) {
        const userText = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "USER.md"));
        const match = userText?.match(/-\s*closeness_preference:\s*([a-z_]+)/i);
        const fromUser = parseClosenessPreference(match?.[1]);
        if (fromUser) {
          contract.soul.closeness_preference = fromUser;
        }
      }

      if (!contract.identity.home_city) errors.push("Meta missing home_city");
      if (!contract.identity.home_timezone) errors.push("Meta missing home_timezone");
      if (!contract.identity.base_environment) errors.push("Identity missing base_environment");
      if (!contract.rich?.display_name) errors.push("Identity missing display_name");

      if (errors.length > 0) {
        return {
          ok: false,
          code: "invalid_legacy_profile",
          errors,
          parse_warnings: parsed.parse_warnings,
        };
      }

      const avatarMissing = isWorkspaceAvatarMissing(workspaceDir);

      if (params.dryRun) {
        return {
          ok: true,
          dry_run: true,
          action: "adopt_preview",
          workspace_dir: path.resolve(workspaceDir),
          agent_id: agentId,
          avatar_missing: avatarMissing,
          parse_warnings: parsed.parse_warnings,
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
        const rendered = renderPersonaProfileMarkdown(writeRes.record.contract, {
          revision: writeRes.revision,
          updated_at: writeRes.updated_at,
        });
        atomicWriteTextFile(profilePath, rendered);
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
        avatar_missing: avatarMissing,
        parse_warnings: parsed.parse_warnings,
        contract: writeRes.record.contract,
      };
    });
  }

  async exportProfileMarkdownAndSync(
    workspaceDir: string,
    agentId = "main",
  ): Promise<{ ok: true; revision: number; updated_at: string; contract: PersonaContractV1 } | { ok: false; reason: string }> {
    return this.workspaceQueue.enqueue(this.queueKey(workspaceDir, agentId), async () => {
      const record = await this.stateStore.getRecord(workspaceDir, agentId);
      if (!record?.managed) {
        return { ok: false, reason: "managed_profile_required" };
      }
      const profilePath = resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md");
      const rendered = renderPersonaProfileMarkdown(record.contract, {
        revision: record.revision,
        updated_at: record.updated_at,
      });
      atomicWriteTextFile(profilePath, rendered);
      await this.stateStore.recordProjectionRecovery({
        workspaceDir,
        agentId,
        profileSyncedRevision: record.revision,
        lastError: undefined,
      });
      return {
        ok: true,
        revision: record.revision,
        updated_at: record.updated_at,
        contract: record.contract,
      };
    });
  }
}
