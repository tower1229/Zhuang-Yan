import type { AnyAgentTool } from "openclaw/plugin-sdk/core";
import { buildPersonaDoctorReport } from "../commands/persona_command";
import type { InterviewStateManager } from "../interview/interview_state";
import type { PersonaPluginRuntimeConfig } from "../plugin_metadata";
import { listExistingWorkspaceTargets } from "../profile/workspace_files";
import type { LlmCompleteRuntimeLike } from "../quality/quality_gate";
import { getPersonaCapabilities } from "../rpc/gateway_methods";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import type { PersonaWorkspaceDraftFiles } from "../types/persona_contract";

function wrapToolPayload(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

const COMMIT_FILES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["profile", "projections"],
  properties: {
    profile: {
      type: "string",
      minLength: 1,
      description: "Full drafted persona/PERSONA_PROFILE.md markdown content.",
    },
    projections: {
      type: "object",
      additionalProperties: false,
      required: ["SOUL.md", "MEMORY.md", "IDENTITY.md", "USER.md"],
      properties: {
        "SOUL.md": { type: "string", minLength: 1 },
        "MEMORY.md": { type: "string", minLength: 1 },
        "IDENTITY.md": { type: "string", minLength: 1 },
        "USER.md": { type: "string", minLength: 1 },
      },
    },
  },
} as const;

const INTERVIEW_ADVANCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: {
      type: "string",
      enum: [
        "start",
        "confirm_overwrite",
        "set_human_mbti",
        "set_gender",
        "set_name",
        "set_age",
        "set_support_mode_field",
        "set_user_facts",
        "cancel",
        "status",
      ],
    },
    mode: { type: "string", enum: ["init", "rebuild"] },
    language: { type: "string", enum: ["zh", "en"] },
    confirmed: { type: "boolean" },
    human_mbti: { type: "string" },
    gender: { type: "string", enum: ["Male", "Female"] },
    persona_name: { type: "string" },
    persona_age: { type: "integer", minimum: 16, maximum: 99 },
    support_field: {
      type: "string",
      enum: [
        "expressiveness",
        "pacing",
        "closeness_preference",
        "emotional_intensity_tolerance",
        "first_need_when_distressed",
      ],
    },
    support_value: { type: "string" },
    user_facts: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string" },
        call_them: { type: "string" },
        pronouns: { type: "string" },
        pronouns_asked: { type: "boolean" },
        timezone: { type: "string" },
        notes: { type: "string" },
      },
    },
  },
} as const;

export function createPersonaTools(deps: {
  workspaceDir: string;
  agentId: string;
  sessionKey: string;
  lifecycleService: PersonaLifecycleService;
  interviewManager: InterviewStateManager;
  runtimeCfg: PersonaPluginRuntimeConfig;
  llmRuntime?: LlmCompleteRuntimeLike;
}): AnyAgentTool[] {
  const {
    workspaceDir,
    agentId,
    sessionKey,
    lifecycleService,
    interviewManager,
    runtimeCfg,
    llmRuntime,
  } = deps;

  const handleCommit = async (isRebuild: boolean, rawParams: unknown) => {
    const input = (rawParams ?? {}) as {
      profile?: string;
      projections?: Record<string, string>;
    };
    const files: PersonaWorkspaceDraftFiles = {
      "persona/PERSONA_PROFILE.md": String(input.profile ?? ""),
      "SOUL.md": String(input.projections?.["SOUL.md"] ?? ""),
      "MEMORY.md": String(input.projections?.["MEMORY.md"] ?? ""),
      "IDENTITY.md": String(input.projections?.["IDENTITY.md"] ?? ""),
      "USER.md": String(input.projections?.["USER.md"] ?? ""),
    };

    const result = await lifecycleService.commitOrRebuildProfile({
      workspaceDir,
      agentId,
      isRebuild,
      files,
      llmRuntime,
      enableLlmQualityReview: runtimeCfg.enableLlmQualityReview,
      llmReviewTimeoutMs: runtimeCfg.llmReviewTimeoutMs,
    });

    if (result.ok === true) {
      await interviewManager.clearSession(sessionKey);
    }
    return wrapToolPayload(result);
  };

  return [
    {
      name: "persona_lifecycle_status",
      label: "Persona lifecycle status",
      description:
        "Read authoritative managed PersonaContractV1 status, revision, recent evolutions, and capabilities from openKeyedStoreV2.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      } as unknown as AnyAgentTool["parameters"],
      async execute() {
        const record = await lifecycleService.getRecord(workspaceDir, agentId);
        return wrapToolPayload({
          managed: Boolean(record?.managed),
          revision: record?.revision ?? 0,
          updated_at: record?.updated_at ?? null,
          contract: record?.contract ?? null,
          last_evolutions: record?.last_evolutions ?? {},
          capabilities: getPersonaCapabilities(),
        });
      },
    },
    {
      name: "persona_lifecycle_doctor",
      label: "Persona lifecycle doctor",
      description:
        "Diagnose managed persona contract health, projection sync status, and workspace file posture.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      } as unknown as AnyAgentTool["parameters"],
      async execute() {
        const report = await buildPersonaDoctorReport({
          workspaceDir,
          agentId,
          lifecycleService,
        });
        return wrapToolPayload(report);
      },
    },
    {
      name: "persona_interview_advance",
      label: "Advance persona interview",
      description:
        "Advance, query, or cancel the phased Step 0-8 persona initialization/rebuild interview state machine for this session.",
      parameters: INTERVIEW_ADVANCE_SCHEMA as unknown as AnyAgentTool["parameters"],
      async execute(_callId, params) {
        const input = (params ?? {}) as Parameters<InterviewStateManager["advance"]>[1];
        const existingTargets =
          input.action === "start" ? listExistingWorkspaceTargets(workspaceDir) : undefined;
        const result = await interviewManager.advance(sessionKey, {
          ...input,
          ...(existingTargets ? { existingTargets } : {}),
        });
        return wrapToolPayload(result);
      },
    },
    {
      name: "persona_commit_initialization",
      label: "Commit Persona initialization",
      description:
        "Validate through the deterministic quality gate, commit revision 1 to openKeyedStoreV2, and write the 5 workspace persona files (preserving existing IDENTITY.md Avatar).",
      parameters: COMMIT_FILES_SCHEMA as unknown as AnyAgentTool["parameters"],
      async execute(_callId, params) {
        return handleCommit(false, params);
      },
    },
    {
      name: "persona_rebuild_managed_profile",
      label: "Rebuild managed Persona Profile",
      description:
        "Validate through the deterministic quality gate and freshness audit, increment revision in openKeyedStoreV2, and rebuild the 5 workspace persona files (preserving existing IDENTITY.md Avatar).",
      parameters: COMMIT_FILES_SCHEMA as unknown as AnyAgentTool["parameters"],
      async execute(_callId, params) {
        return handleCommit(true, params);
      },
    },
  ];
}
