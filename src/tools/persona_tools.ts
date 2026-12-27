import type { AnyAgentTool } from "openclaw/plugin-sdk/core";
import { getPersonaCapabilities } from "../contracts/capabilities";
import { portraitSchema, renderPortrait } from "../interview/portrait";
import { interviewMenu } from "../interview/choices";
import { readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import { drawSample } from "../sampling/persona_sample";
import { INTERVIEW_ACTIONS, resolveInterviewStart, type InterviewStateManager } from "../interview/interview_state";
import { INTERVIEW_REFERENCES } from "../interview/drafting";
import { isPlainRecord } from "../lib/guards";
import type { PersonaPluginRuntimeConfig } from "../plugin_metadata";
import type { LlmCompleteRuntimeLike } from "../quality/quality_gate";
import { buildPersonaDoctorReport } from "../runtime/persona_doctor";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import type { InterviewSessionState, PersonaWorkspaceDraftFiles } from "../types/persona_contract";

function wrapToolPayload(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

const EMPTY_PARAMETERS = { type: "object", properties: {}, additionalProperties: false } as const;

export function readDraftFiles(value: unknown, state?: InterviewSessionState): PersonaWorkspaceDraftFiles {
  const input = isPlainRecord(value) ? value : {};
  if (state && input.portrait !== undefined) {
    if (Object.keys(input).length !== 1) throw new Error("Send the portrait alone");
    return renderPortrait(input.portrait, state);
  }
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
  properties: {
    portrait: portraitSchema,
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
    question: { type: "string", description: "ID of the current question." },
    choice: { type: "string", description: "Literal displayed option ID or exact label. No free text." },
  },
} as const;

export function sampleForInterview(lifecycle: PersonaLifecycleService, workspaceDir: string, agentId: string) {
  return async (state: import("../types/persona_contract").InterviewSessionState) => {
    const current = await lifecycle.getRecord(workspaceDir, agentId);
    const profile = "persona/PERSONA_PROFILE.md";
    const legacy = !current && state.existing_targets.includes(profile)
      ? readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, profile)) : undefined;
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
      (interview) => lifecycleService.commitOrRebuildProfile({
        workspaceDir,
        agentId,
        sessionKey,
        isRebuild,
        interview,
        files: readDraftFiles(rawParams, interview),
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
      catalogMode: "direct-only",
      label: "Advance persona interview",
      description:
        "Start or inspect the choice-only interview. choose takes the literal selected option and current question ID. Always wait for the user's explicit preview confirmation before drafting. The approved portrait tool performs preflight automatically.",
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
            files: readDraftFiles(params.draft, interview),
          });
          return wrapToolPayload({ ...result, preflight: true, written: false });
        }
        const input = (params ?? {}) as Parameters<InterviewStateManager["advance"]>[1];
        const result = await interviewManager.advance(sessionKey, {
          action: input.action, language: input.language === "en" ? "en" : "zh",
          question: input.question, choice: input.choice,
          sampleForDraft: sampleForInterview(lifecycleService, workspaceDir, agentId),
          workspaceDir, workspaceKey,
          ...(input.action === "start" ? resolveInterviewStart(workspaceDir, input.mode) : {}),
        });
        if (result.state && !result.state.preview_confirmed) {
          return wrapToolPayload({ ...result, question: interviewMenu(result.state)?.question, guidance: "Show only message verbatim, then wait for a choice." });
        }
        if (result.ok && result.state?.step === 8) {
          return wrapToolPayload({ ...result, drafting: interviewManager.draftingBrief(result.state) });
        }
        return wrapToolPayload(result);
      },
    },
    {
      name: "persona_commit_initialization",
      catalogMode: "direct-only",
      label: "Commit Persona initialization",
      description:
        "After matching interview confirmation, send only portrait with original prose. The plugin assembles all five files, runs preflight and requests one-time approval. Preserves Avatar.",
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
        "After matching interview confirmation, send only portrait with original prose. The plugin assembles all five files, runs preflight and requests one-time approval. Preserves Avatar.",
      parameters: COMMIT_FILES_SCHEMA,
      async execute(_callId, params) {
        return handleCommit(true, params);
      },
    },
  ];
}
