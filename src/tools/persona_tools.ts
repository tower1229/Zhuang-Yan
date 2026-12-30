import type { AnyAgentTool } from "openclaw/plugin-sdk/core";
import { getPersonaCapabilities } from "../contracts/capabilities";
import { SUPPORT_MODE_ORDER, type SupportReceptionMode } from "../contracts/support_reception";
import { buildDraftingDirectives, INTERVIEW_REFERENCES } from "../interview/drafting";
import {
  INTERVIEW_ACTIONS,
  resolveInterviewStart,
  type InterviewAdvanceInput,
  type InterviewStateManager,
  type JumpableInterviewStep,
} from "../interview/interview_state";
import { isPlainRecord } from "../lib/guards";
import type { PersonaPluginRuntimeConfig } from "../plugin_metadata";
import { readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import type { LlmCompleteRuntimeLike } from "../quality/quality_gate";
import { buildPersonaDoctorReport } from "../runtime/persona_doctor";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import { hasRegion, lookupCity } from "../sampling/cities";
import { drawSample } from "../sampling/persona_sample";
import type {
  HomeLocation,
  InterviewSessionState,
  PersonaWorkspaceDraftFiles,
} from "../types/persona_contract";

function wrapToolPayload(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

const EMPTY_PARAMETERS = { type: "object", properties: {}, additionalProperties: false } as const;

export function readDraftFiles(value: unknown): PersonaWorkspaceDraftFiles {
  const input = isPlainRecord(value) ? value : {};
  const projections = isPlainRecord(input.projections) ? input.projections : {};
  // Preserve the approved text exactly. The quality gate reports missing or mistyped files.
  const markdown = (text: unknown) => (typeof text === "string" ? text : "");
  return {
    "persona/PERSONA_PROFILE.md": markdown(input.profile),
    "SOUL.md": markdown(projections.soul),
    "MEMORY.md": markdown(projections.memory),
    "IDENTITY.md": markdown(projections.identity),
    "USER.md": markdown(projections.user),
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
      required: ["soul", "memory", "identity", "user"],
      properties: {
        soul: {
          type: "string",
          minLength: 1,
          description: "Full drafted SOUL.md markdown content.",
        },
        memory: {
          type: "string",
          minLength: 1,
          description: "Managed MEMORY.md markdown content.",
        },
        identity: {
          type: "string",
          minLength: 1,
          description: "Managed IDENTITY.md fields only. Omit Avatar and other external fields.",
        },
        user: {
          type: "string",
          minLength: 1,
          description: "Managed USER.md markdown content.",
        },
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
      enum: [...INTERVIEW_ACTIONS, "read_reference", "preflight"],
      description:
        "Semantic interview state machine action. Use read_reference for protocol docs and preflight to validate drafted files without approval.",
    },
    draft: COMMIT_FILES_SCHEMA,
    reference: { type: "string", enum: Object.keys(INTERVIEW_REFERENCES) },
    page: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["init", "rebuild"] },
    language: { type: "string", enum: ["zh", "en"] },
    city_pool: {
      type: "string",
      description: 'Optional geographic pool on start: "global" or 2-letter country code (e.g. "JP").',
    },
    requested_city: {
      type: "string",
      description: "Optional explicit city selector on start (e.g. \"CN/浙江/杭州\" or city name).",
    },
    confirmed: {
      type: "boolean",
      description: "Confirmation boolean for confirm_overwrite (Step 0) or confirm_preview (Step 8).",
    },
    human_mbti: { type: "string", description: "User's 4-letter MBTI code (Step 1)." },
    gender: { type: "string", enum: ["Male", "Female"], description: "Persona gender (Step 2)." },
    partner_mbti: {
      type: "string",
      description: "Override partner 4-letter MBTI code (Step 3/4 or pre-confirmation Step 8).",
    },
    persona_name: {
      type: "string",
      description: "Selected or custom persona name (Step 3/4). Omit with rejected_names to refresh suggestions.",
    },
    rejected_names: {
      type: "array",
      items: { type: "string" },
      description: "Previously suggested names the user rejected (deduplicated and excluded in future batches).",
    },
    persona_age: {
      type: "integer",
      minimum: 16,
      maximum: 99,
      description: "Persona integer age between 16 and 99 (Step 5).",
    },
    support_field: {
      type: "string",
      enum: [...SUPPORT_MODE_ORDER],
      description: "Support reception dimension to record (Step 6).",
    },
    support_value: {
      type: "string",
      description: "Enum value for support_field (Step 6).",
    },
    reuse_saved: {
      type: "boolean",
      description:
        "Reuse saved preferences from USER.md during rebuild (Step 6): advances to Step 7 when all 5 dimensions are present (optionally with a single support_field + support_value override), or seeds partial saved dimensions and continues asking only the remaining missing dimensions.",
    },
    skip_remaining: {
      type: "boolean",
      description: "Skip remaining unanswered support preferences and advance to Step 7.",
    },
    user_facts: {
      type: "object",
      additionalProperties: false,
      properties: {
        reuse_existing: { type: "boolean" },
        name: { type: "string" },
        call_them: { type: "string" },
        pronouns: { type: "string" },
        pronouns_asked: { type: "boolean" },
        timezone: { type: "string" },
        notes: { type: "string" },
        notes_asked: { type: "boolean" },
      },
      description: "User facts and optional durable notes (Step 7).",
    },
    jump_to_step: {
      type: "integer",
      enum: [2, 3, 5, 6, 7],
      description: "Jump back to an earlier step to edit before confirming preview (Step 8).",
    },
  },
} as const;

export function sampleForInterview(
  lifecycle: PersonaLifecycleService,
  workspaceDir: string,
  agentId: string,
) {
  return async (state: InterviewSessionState) => {
    const current = await lifecycle.getRecord(workspaceDir, agentId);
    const profile = "persona/PERSONA_PROFILE.md";
    const legacy =
      !current && state.existing_targets.includes(profile)
        ? readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, profile))
        : undefined;
    return drawSample(state, current, legacy?.match(/^- home_city:[ \t]*(.+)$/mi)?.[1]);
  };
}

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

  const workspaceKey = lifecycleService.scopeKey(workspaceDir, agentId);
  const handleCommit = async (isRebuild: boolean, rawParams: unknown) => {
    const result = await interviewManager.commit(
      sessionKey,
      workspaceKey,
      isRebuild ? "rebuild" : "init",
      (interview) =>
        lifecycleService.commitOrRebuildProfile({
          workspaceDir,
          agentId,
          sessionKey,
          isRebuild,
          interview,
          files: readDraftFiles(rawParams),
          llmRuntime,
          enableLlmQualityReview: runtimeCfg.enableLlmQualityReview,
          llmReviewTimeoutMs: runtimeCfg.llmReviewTimeoutMs,
        }),
    );
    const interviewActive = result.ok === true || result.code === "interview_not_ready" ? false : true;
    return wrapToolPayload({ ...result, interview_active: interviewActive });
  };

  return [
    {
      name: "persona_lifecycle_status",
      label: "Persona lifecycle status",
      description:
        "Read authoritative managed PersonaContractV1 status, revision, recent evolutions, and capabilities from openKeyedStoreV2.",
      parameters: EMPTY_PARAMETERS,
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
      parameters: EMPTY_PARAMETERS,
      async execute() {
        const report = await buildPersonaDoctorReport({
          workspaceDir,
          agentId,
          lifecycleService,
          interviewManager,
          sessionKey,
        });
        return wrapToolPayload(report);
      },
    },
    {
      name: "persona_interview_advance",
      catalogMode: "direct-only",
      label: "Advance persona interview",
      description:
        "Advance the semantic persona interview state machine (Steps 0-8), read protocol references, or preflight drafted files before commit.",
      parameters: INTERVIEW_ADVANCE_SCHEMA,
      async execute(_callId, params) {
        const raw = isPlainRecord(params) ? params : {};
        if (raw.action === "read_reference") {
          const refResult = await interviewManager.readReference(
            sessionKey,
            workspaceKey,
            raw.reference,
            raw.page,
          );
          const refActive = refResult.ok === true ? true : refResult.code === "interview_not_ready" ? false : true;
          return wrapToolPayload({ ...refResult, interview_active: refActive });
        }
        if (raw.action === "preflight") {
          const interview = await interviewManager.readyInterview(sessionKey, workspaceKey);
          if (!interview) {
            return wrapToolPayload({ ok: false, code: "interview_not_ready", interview_active: false });
          }
          const result = await lifecycleService.preflightDraft({
            workspaceDir,
            agentId,
            sessionKey,
            interview,
            isRebuild: interview.mode === "rebuild",
            files: readDraftFiles(raw.draft),
          });
          return wrapToolPayload({ ...result, preflight: true, written: false, interview_active: true });
        }

        const language: "zh" | "en" = raw.language === "en" ? "en" : "zh";
        let cityPool: string | undefined;
        let requestedCity: HomeLocation | undefined;

        if (raw.action === "start") {
          const hasCityPool = typeof raw.city_pool === "string" && raw.city_pool.trim().length > 0;
          const hasRequestedCity =
            typeof raw.requested_city === "string" && raw.requested_city.trim().length > 0;
          if (hasCityPool && hasRequestedCity) {
            return wrapToolPayload({
              ok: false,
              interview_active: false,
              message:
                language === "en"
                  ? "Choose either city_pool or requested_city, not both."
                  : "请单选 city_pool 或 requested_city，不要同时传入。",
            });
          }
          if (hasCityPool) {
            const normalizedPool = (raw.city_pool as string).trim().toLowerCase();
            if (normalizedPool === "global") {
              cityPool = "global";
            } else {
              const regionCode = normalizedPool.toUpperCase();
              if (!hasRegion(regionCode)) {
                return wrapToolPayload({
                  ok: false,
                  interview_active: false,
                  message:
                    language === "en"
                      ? `Unknown city_pool region "${raw.city_pool}". Use "global" or a valid 2-letter country code.`
                      : `无效的地区代码 "${raw.city_pool}"，请使用 "global" 或有效的两位国家代码。`,
                });
              }
              cityPool = regionCode;
            }
          }
          if (hasRequestedCity) {
            requestedCity = lookupCity((raw.requested_city as string).trim(), language);
            if (!requestedCity) {
              return wrapToolPayload({
                ok: false,
                interview_active: false,
                message:
                  language === "en"
                    ? `Unknown or ambiguous city "${raw.requested_city}". Use CC/Area/City.`
                    : `城市 "${raw.requested_city}" 不存在或有重名，请使用 国家代码/地区/城市名。`,
              });
            }
          }
        }

        const advanceInput: InterviewAdvanceInput = {
          action: raw.action as InterviewAdvanceInput["action"],
          language,
          cityPool,
          requestedCity,
          confirmed: typeof raw.confirmed === "boolean" ? raw.confirmed : undefined,
          human_mbti: typeof raw.human_mbti === "string" ? raw.human_mbti : undefined,
          gender: raw.gender === "Male" || raw.gender === "Female" ? raw.gender : undefined,
          partner_mbti: typeof raw.partner_mbti === "string" ? raw.partner_mbti : undefined,
          persona_name: typeof raw.persona_name === "string" ? raw.persona_name : undefined,
          rejected_names: Array.isArray(raw.rejected_names)
            ? raw.rejected_names.filter((item): item is string => typeof item === "string")
            : undefined,
          persona_age: typeof raw.persona_age === "number" ? raw.persona_age : undefined,
          support_field:
            typeof raw.support_field === "string"
              ? (raw.support_field as keyof SupportReceptionMode)
              : undefined,
          support_value: typeof raw.support_value === "string" ? raw.support_value : undefined,
          reuse_saved: typeof raw.reuse_saved === "boolean" ? raw.reuse_saved : undefined,
          skip_remaining: typeof raw.skip_remaining === "boolean" ? raw.skip_remaining : undefined,
          user_facts: isPlainRecord(raw.user_facts)
            ? (raw.user_facts as InterviewAdvanceInput["user_facts"])
            : undefined,
          jump_to_step:
            typeof raw.jump_to_step === "number"
              ? (raw.jump_to_step as JumpableInterviewStep)
              : undefined,
          sampleForDraft: sampleForInterview(lifecycleService, workspaceDir, agentId),
          workspaceDir,
          workspaceKey,
          ...(raw.action === "start"
            ? resolveInterviewStart(
                workspaceDir,
                raw.mode === "rebuild" ? "rebuild" : "init",
              )
            : {}),
        };

        const result = await interviewManager.advance(sessionKey, advanceInput);
        const interviewActive = Boolean(result.state?.active);
        if (result.ok && result.state?.step === 8 && result.state.preview_confirmed) {
          const brief = interviewManager.draftingBrief(result.state);
          return wrapToolPayload({
            ...result,
            interview_active: interviewActive,
            drafting: brief,
            guidance: buildDraftingDirectives(result.state, brief),
          });
        }
        if (result.ok && result.state) {
          return wrapToolPayload({
            ...result,
            interview_active: interviewActive,
            guidance: interviewManager.buildActiveInterviewInjection(result.state, workspaceDir),
          });
        }
        return wrapToolPayload({ ...result, interview_active: interviewActive });
      },
    },
    {
      name: "persona_commit_initialization",
      catalogMode: "direct-only",
      label: "Commit Persona initialization",
      description:
        "After Step 8 preview confirmation, submit { profile, projections: { soul, memory, identity, user } } for all five files. Preflight and one-time approval run automatically. Preserves Avatar, existing USER.md Notes, and external MEMORY.md content.",
      parameters: COMMIT_FILES_SCHEMA,
      async execute(_callId, params) {
        return handleCommit(false, params);
      },
    },
    {
      name: "persona_rebuild_managed_profile",
      catalogMode: "direct-only",
      label: "Rebuild managed Persona Profile",
      description:
        "After Step 8 preview confirmation, submit { profile, projections: { soul, memory, identity, user } } for all five files. Preflight and one-time approval run automatically. Preserves Avatar, existing USER.md Notes, and external MEMORY.md content.",
      parameters: COMMIT_FILES_SCHEMA,
      async execute(_callId, params) {
        return handleCommit(true, params);
      },
    },
  ];
}
