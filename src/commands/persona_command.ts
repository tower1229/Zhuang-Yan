import type { OpenClawPluginApi, PluginCommandContext, PluginCommandResult } from "openclaw/plugin-sdk/core";
import { hasRegion, lookupCity } from "../sampling/cities";
import { getPersonaCapabilities } from "../contracts/capabilities";
import { resolveInterviewStart, type InterviewStateManager } from "../interview/interview_state";
import { PERSONA_PLUGIN_ID, PERSONA_PLUGIN_VERSION } from "../plugin_metadata";
import { buildPersonaDoctorReport } from "../runtime/persona_doctor";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import { resolveAgentId, resolveWorkspaceDir } from "../runtime/workspace_resolver";

export { buildPersonaDoctorReport };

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
    const workspaceKey = deps.lifecycleService.scopeKey(workspaceDir, agentId);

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
            last_draw: record?.recent_samples?.[0] ? {
              city: record.recent_samples[0].home_city, area: record.recent_samples[0].home_area,
              country: record.recent_samples[0].country_code, source: record.recent_samples[0].city_source,
            } : null,
            last_evolutions: record?.last_evolutions ?? {},
            active_interview: interview?.active && interview.workspace_key === workspaceKey
              ? { mode: interview.mode, step: interview.step, approval: interview.approval?.status ?? null, language: interview.interview_language }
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
        interviewManager: deps.interviewManager,
        sessionKey,
      });
      return { text: JSON.stringify(report, null, 2) };
    }

    if (subcommand === "recover") {
      const { response, completedInterview } = await deps.lifecycleService.recover(workspaceDir, agentId);
      if (completedInterview) {
        try {
          await deps.interviewManager.clearSession(completedInterview.session_key, completedInterview.id);
        } catch {
          response.interview_cleanup_warning = "Interview cleanup failed. Cancel the completed interview.";
        }
      }
      return { text: JSON.stringify(response, null, 2) };
    }

    if (subcommand === "resume") {
      const result = await deps.interviewManager.resumeLegacy(
        sessionKey, workspaceKey, workspaceDir, flags.has("--confirm-overwrite"),
      );
      return { text: JSON.stringify(result) };
    }

    if (subcommand === "init") {
      const { mode, existingTargets } = resolveInterviewStart(workspaceDir, flags.has("--rebuild") ? "rebuild" : "init");
      const language = flags.has("--en") ? "en" : "zh";
      const cityIndex = tokens.findIndex((token) => token.toLowerCase() === "--city");
      const regionIndex = tokens.findIndex((token) => token.toLowerCase() === "--region");
      const cityPool = flags.has("--global") ? "global" : regionIndex >= 0 ? tokens[regionIndex + 1]?.toUpperCase() : undefined;
      const selectors = tokens.filter((token) => /^--(?:city|global|region)$/i.test(token));
      if (selectors.length > 1 || (regionIndex >= 0 && (!cityPool || !hasRegion(cityPool)))) {
        return { text: language === "en" ? "Choose one valid --region CC, --city or --global." : "请单选有效的 --region 国家代码、--city 或 --global。" };
      }
      const city = tokens.slice(cityIndex + 1).join(" ").split(/(?:^| )--/)[0];
      const requestedCity = cityIndex < 0 ? undefined : lookupCity(city, language);
      if (cityIndex >= 0 && !requestedCity) {
        return { text: language === "en" ? "Unknown or ambiguous city. Use --city CC/Area/City." : "城市不存在或有重名，请用 --city 国家代码/地区/城市名。" };
      }
      const result = await deps.interviewManager.advance(sessionKey, {
        requestedCity, cityPool,
        action: "start",
        restart: true,
        workspaceKey,
        mode,
        language,
        existingTargets,
      });
      if (!result.ok || !result.state) return { text: result.message };
      if (result.state.step === 0) {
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
                hint: synced.reason === "managed_profile_required" ? "Run /persona init." : "Check /persona doctor and run /persona recover.",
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
      text: "Usage: /persona [status | doctor | recover | resume [--confirm-overwrite] | init [--rebuild] [--en] [--city CC/City | --region CC | --global] | adopt [--dry-run] [--sync] | export [--sync]]",
    };
  };
}

export function registerPersonaCommand(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  interviewManager: InterviewStateManager;
}): void {
  if (typeof deps.api.registerCommand !== "function") return;
  const handler = createPersonaCommandHandler(deps);
  deps.api.registerCommand({
    name: "persona",
    description:
      "Inspect persona status, run doctor, recover pending files, start an interview, adopt a legacy profile or export PersonaContractV1.",
    acceptsArgs: true,
    async handler(ctx) {
      try {
        return await handler(ctx);
      } catch (error) {
        deps.api.logger?.warn?.(`Persona command failed: ${String(error)}`);
        return { text: JSON.stringify({ ok: false, code: "persona_command_failed", hint: "Check /persona doctor and the Gateway logs." }) };
      }
    },
  });
}
