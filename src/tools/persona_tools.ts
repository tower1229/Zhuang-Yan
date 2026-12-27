import type { AnyAgentTool } from "openclaw/plugin-sdk/core";
import { getPersonaCapabilities } from "../contracts/capabilities";
import { SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import { readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import { drawSample } from "../sampling/persona_sample";
import { INTERVIEW_ACTIONS, resolveInterviewStart, type InterviewStateManager } from "../interview/interview_state";
import { INTERVIEW_REFERENCES } from "../interview/drafting";
import { isPlainRecord } from "../lib/guards";
import type { PersonaPluginRuntimeConfig } from "../plugin_metadata";
import type { LlmCompleteRuntimeLike } from "../quality/quality_gate";
import { buildPersonaDoctorReport } from "../runtime/persona_doctor";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import type { PersonaWorkspaceDraftFiles } from "../types/persona_contract";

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
  const markdown = (text: unknown) => typeof text === "string" ? text : "";
  return {
    "persona/PERSONA_PROFILE.md": markdown(input.profile),
    "SOUL.md": markdown(projections["SOUL.md"]),
    "MEMORY.md": markdown(projections["MEMORY.md"]),
    "IDENTITY.md": markdown(projections["IDENTITY.md"]),
    "USER.md": markdown(projections["USER.md"]),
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
        "IDENTITY.md": { type: "string", minLength: 1, description: "Managed identity fields only. Omit Avatar and other external fields." },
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
      enum: [...INTERVIEW_ACTIONS, "read_reference", "preflight"],
      description: "Read initialization_flow during the interview. At Step 8 read drafting resources and preflight the draft without approval.",
    },
    draft: COMMIT_FILES_SCHEMA,
    reference: { type: "string", enum: Object.keys(INTERVIEW_REFERENCES) },
    page: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["init", "rebuild"] },
    language: { type: "string", enum: ["zh", "en"] },
    confirmed: { type: "boolean" },
    human_mbti: { type: "string" },
    gender: { type: "string", enum: ["Male", "Female"] },
    persona_name: { type: "string" },
    persona_age: { type: "integer", minimum: 16, maximum: 99 },
    support_field: {
      type: "string",
      enum: SUPPORT_MODE_ORDER,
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

  const workspaceKey = lifecycleService.scopeKey(workspaceDir, agentId);
  const handleCommit = async (isRebuild: boolean, rawParams: unknown) => {
    const files = readDraftFiles(rawParams);
    const result = await interviewManager.commit(
      sessionKey,
      workspaceKey,
      isRebuild ? "rebuild" : "init",
      (interview) => lifecycleService.commitOrRebuildProfile({
        workspaceDir,
        agentId,
        sessionKey,
        isRebuild,
        interview,
        files,
        llmRuntime,
        enableLlmQualityReview: runtimeCfg.enableLlmQualityReview,
        llmReviewTimeoutMs: runtimeCfg.llmReviewTimeoutMs,
      }),
    );
    return wrapToolPayload(result);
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
      label: "Advance persona interview",
      description:
        "Advance or inspect the Step 0-8 interview. Step 8 returns a structured drafting brief. Use preflight({draft: {profile, projections}}) before requesting a write.",
      parameters: INTERVIEW_ADVANCE_SCHEMA,
      async execute(_callId, params) {
        if (isPlainRecord(params) && params.action === "read_reference") {
          return wrapToolPayload(await interviewManager.readReference(
            sessionKey, workspaceKey, params.reference, params.page,
          ));
        }
        if (isPlainRecord(params) && params.action === "preflight") {
          const interview = await interviewManager.readyInterview(sessionKey, workspaceKey);
          if (!interview) return wrapToolPayload({ ok: false, code: "interview_not_ready" });
          const result = await lifecycleService.preflightDraft({
            workspaceDir, agentId, sessionKey, interview, isRebuild: interview.mode === "rebuild",
            files: readDraftFiles(params.draft),
          });
          return wrapToolPayload({ ...result, preflight: true, written: false });
        }
        const input = (params ?? {}) as Parameters<InterviewStateManager["advance"]>[1];
        const result = await interviewManager.advance(sessionKey, {
          ...input,
          restart: false,
          requestedCity: undefined,
          cityPool: undefined,
          sampleForDraft: async (state) => {
            const current = await lifecycleService.getRecord(workspaceDir, agentId);
            const profile = "persona/PERSONA_PROFILE.md";
            const legacy = !current && state.existing_targets.includes(profile)
              ? readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, profile)) : undefined;
            return drawSample(state, current, legacy?.match(/^- home_city:[ \t]*(.+)$/mi)?.[1]);
          },
          workspaceKey,
          ...(input.action === "start" ? resolveInterviewStart(workspaceDir, input.mode) : {}),
        });
        if (result.ok && input.action === "start") {
          return wrapToolPayload({ ...result, guidance: "Read initialization_flow via action read_reference before interviewing." });
        }
        // A turn can reach Step 8 and call the write tool before another prompt hook runs.
        if (result.ok && result.state?.step === 8) {
          return wrapToolPayload({ ...result, drafting: interviewManager.draftingBrief(result.state) });
        }
        return wrapToolPayload(result);
      },
    },
    {
      name: "persona_commit_initialization",
      label: "Commit Persona initialization",
      description:
        "Requires a matching, confirmed Step 8 interview. Validate through the deterministic quality gate, commit revision 1 to openKeyedStoreV2, and write the 5 workspace persona files (preserving existing IDENTITY.md Avatar).",
      parameters: COMMIT_FILES_SCHEMA,
      async execute(_callId, params) {
        return handleCommit(false, params);
      },
    },
    {
      name: "persona_rebuild_managed_profile",
      label: "Rebuild managed Persona Profile",
      description:
        "Requires a matching, confirmed Step 8 interview. Validate through the deterministic quality gate and freshness audit, increment revision in openKeyedStoreV2, and rebuild the 5 workspace persona files (preserving existing IDENTITY.md Avatar).",
      parameters: COMMIT_FILES_SCHEMA,
      async execute(_callId, params) {
        return handleCommit(true, params);
      },
    },
  ];
}
