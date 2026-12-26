import type { OpenClawPluginApi, PluginCommandContext, PluginCommandResult } from "openclaw/plugin-sdk/core";
import type { InterviewStateManager } from "../interview/interview_state";
import { PERSONA_PLUGIN_ID, PERSONA_PLUGIN_VERSION } from "../plugin_metadata";
import {
  inspectWorkspaceFiles,
  listExistingWorkspaceTargets,
} from "../profile/workspace_files";
import { getPersonaCapabilities } from "../rpc/gateway_methods";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import { resolveAgentId, resolveWorkspaceDir } from "../runtime/workspace_resolver";

export async function buildPersonaDoctorReport(params: {
  workspaceDir: string;
  agentId: string;
  lifecycleService: PersonaLifecycleService;
}): Promise<Record<string, unknown>> {
  const record = await params.lifecycleService.getRecord(params.workspaceDir, params.agentId);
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
    if (!profileFile?.exists) {
      issues.push("persona/PERSONA_PROFILE.md is missing on disk; run /persona export --sync to re-export.");
    }
    if (record.projection_recovery.last_projection_error) {
      issues.push(`Last projection sync error: ${record.projection_recovery.last_projection_error}`);
    }
    if (record.projection_recovery.profile_synced_revision < record.revision) {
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
    pending_receipts: record ? Object.keys(record.pending_receipts).length : 0,
    projection_recovery: record?.projection_recovery ?? null,
    workspace_files: files,
    notes: [
      "MEMORY.md, USER.md, SOUL.md, and IDENTITY.md (Avatar/third-party fields) are unlocked for normal OpenClaw & Stella-Selfie evolution and never trigger external_profile_mutation.",
    ],
    issues,
  };
}

function createPersonaCommandHandler(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  interviewManager: InterviewStateManager;
}) {
  return async (ctx: PluginCommandContext): Promise<PluginCommandResult> => {
    const tokens = String(ctx.args ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const subcommand = (tokens[0] || "status").toLowerCase();
    const flags = new Set(tokens.slice(1).map((t) => t.toLowerCase()));
    const workspaceDir = resolveWorkspaceDir(deps.api, {
      agentId: ctx.agentId,
      sessionKey: ctx.sessionKey,
    });
    const agentId = resolveAgentId({ agentId: ctx.agentId, sessionKey: ctx.sessionKey });
    const sessionKey = ctx.sessionKey || `agent:${agentId}:main`;

    if (subcommand === "status") {
      const [record, interview] = await Promise.all([
        deps.lifecycleService.getRecord(workspaceDir, agentId),
        deps.interviewManager.getState(sessionKey),
      ]);
      return {
        text: JSON.stringify(
          {
            plugin: PERSONA_PLUGIN_ID,
            version: PERSONA_PLUGIN_VERSION,
            managed: Boolean(record?.managed),
            revision: record?.revision ?? 0,
            updated_at: record?.updated_at ?? null,
            display_name: record?.contract.rich?.display_name ?? null,
            home_city: record?.contract.identity.home_city ?? null,
            home_timezone: record?.contract.identity.home_timezone ?? null,
            mbti: record?.contract.rich?.mbti ?? null,
            occupation_style: record?.contract.identity.occupation_style ?? null,
            last_evolutions: record?.last_evolutions ?? {},
            active_interview: interview?.active
              ? { mode: interview.mode, step: interview.step, language: interview.interview_language }
              : null,
            capabilities: getPersonaCapabilities(),
          },
          null,
          2,
        ),
      };
    }

    if (subcommand === "doctor") {
      const report = await buildPersonaDoctorReport({
        workspaceDir,
        agentId,
        lifecycleService: deps.lifecycleService,
      });
      return { text: JSON.stringify(report, null, 2) };
    }

    if (subcommand === "init") {
      const existingTargets = listExistingWorkspaceTargets(workspaceDir);
      const mode = flags.has("--rebuild") || existingTargets.length > 0 ? "rebuild" : "init";
      const language = flags.has("--en") ? "en" : "zh";
      const state = await deps.interviewManager.startSession({
        sessionKey,
        mode,
        language,
        existingTargets,
      });
      if (state.step === 0) {
        return {
          text:
            language === "en"
              ? `Persona ${mode} ready (Step 0). Existing targets found: ${existingTargets.join(", ")}. Confirm that SOUL.md, MEMORY.md, USER.md, and persona/PERSONA_PROFILE.md may be rewritten (IDENTITY.md will only patch managed fields and keep Avatar:). Reply "confirm" to begin Step 1.`
              : `人格${mode === "rebuild" ? "重建" : "初始化"}已就绪（Step 0）。检测到现有文件：${existingTargets.join("、")}。确认后将重写 SOUL.md、MEMORY.md、USER.md 与 persona/PERSONA_PROFILE.md，并仅定点更新 IDENTITY.md 受管字段（保留 Avatar 等第三方字段）。请回复“确认”开始 Step 1。`,
        };
      }
      return {
        text:
          language === "en"
            ? "Persona initialization started (Step 1). What is your MBTI type? (e.g., INTJ, ENFP, INFJ)"
            : "人格初始化已启动（Step 1）：你的 MBTI 类型是什么？（例如 INTJ、ENFP、INFJ）",
      };
    }

    if (subcommand === "adopt" || subcommand === "import") {
      const result = await deps.lifecycleService.adoptLegacyWorkspaceProfile({
        workspaceDir,
        agentId,
        dryRun: flags.has("--dry-run"),
        syncProfileMarkdown: flags.has("--sync"),
      });
      return { text: JSON.stringify(result, null, 2) };
    }

    if (subcommand === "export") {
      if (flags.has("--sync")) {
        const synced = await deps.lifecycleService.exportProfileMarkdownAndSync(
          workspaceDir,
          agentId,
        );
        if (!synced.ok) {
          return {
            text: JSON.stringify(
              {
                ok: false,
                reason: synced.reason,
                hint: "Run /persona init to initialize a managed persona contract.",
              },
              null,
              2,
            ),
          };
        }
        return {
          text: JSON.stringify(
            {
              ok: true,
              revision: synced.revision,
              updated_at: synced.updated_at,
              synced_profile_markdown: true,
              contract: synced.contract,
            },
            null,
            2,
          ),
        };
      }

      const record = await deps.lifecycleService.getRecord(workspaceDir, agentId);
      if (!record?.managed) {
        return {
          text: JSON.stringify(
            {
              ok: false,
              reason: "managed_profile_required",
              hint: "Run /persona init to initialize a managed persona contract.",
            },
            null,
            2,
          ),
        };
      }
      return {
        text: JSON.stringify(
          {
            ok: true,
            revision: record.revision,
            updated_at: record.updated_at,
            synced_profile_markdown: false,
            contract: record.contract,
          },
          null,
          2,
        ),
      };
    }

    return {
      text: "Usage: /persona [status | doctor | init [--rebuild] [--en] | adopt [--dry-run] [--sync] | export [--sync]]",
    };
  };
}

export function registerPersonaCommand(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  interviewManager: InterviewStateManager;
}): void {
  if (typeof deps.api.registerCommand !== "function") return;
  deps.api.registerCommand({
    name: "persona",
    description:
      "Zero-LLM persona lifecycle command: inspect status, run doctor, start phased init, adopt legacy profile, or export PersonaContractV1.",
    acceptsArgs: true,
    handler: createPersonaCommandHandler(deps),
  });
}
