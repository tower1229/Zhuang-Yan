import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { registerPersonaCommand } from "../commands/persona_command";
import { InterviewSessions } from "../interview/interview_state";
import { Synthesis } from "../interview/synthesis";
import { PERSONA_INTERVIEW_NAMESPACE, PERSONA_LIFECYCLE_NAMESPACE, resolvePersonaPluginConfig } from "../plugin_metadata";
import { registerPersonaGatewayMethods } from "../rpc/gateway_methods";
import { type KeyedStoreV2Like, openRetainedKeyedStore } from "../storage/keyed_store_adapter";
import { workspace, type LifecycleStore, type LifecycleValue } from "../storage/lifecycle_records";
import { PersonaStateStore } from "../storage/persona_state_store";
import { hasPending } from "../storage/projection_recovery";
import { registerPersonaTools } from "../tools/persona_tools";
import type { InterviewSessionState } from "../types/persona_contract";
import { currentFacts } from "./current_facts";
import { registerInteractionContext, TURN_BOUNDARY } from "./interaction_context";
import { PersonaLifecycleService } from "./persona_lifecycle_service";
import { resolveBoundWorkspace } from "./workspace_resolver";

export function registerPersonaPlugin(api: OpenClawPluginApi, overrides?: {
  lifecycleStore?: LifecycleStore;
  interviewStore?: KeyedStoreV2Like<InterviewSessionState>;
}) {
  const config = resolvePersonaPluginConfig(api.pluginConfig);
  const records = new PersonaStateStore(overrides?.lifecycleStore ??
    openRetainedKeyedStore<LifecycleValue>(api, PERSONA_LIFECYCLE_NAMESPACE));
  const sessions = new InterviewSessions(overrides?.interviewStore ??
    openRetainedKeyedStore<InterviewSessionState>(api, PERSONA_INTERVIEW_NAMESPACE), records);
  if (api.pluginConfig?.receiptTtlMs !== undefined) api.logger?.info("Ignoring obsolete persona receiptTtlMs.");
  const lifecycle = new PersonaLifecycleService(records);
  let disposed = false;
  function active() { if (disposed) throw new Error("Plugin disposed"); }
  const synthesis = new Synthesis(records, sessions, config, api.runtime.llm?.complete?.bind(api.runtime.llm));
  const runtime = { api, config, lifecycle, synthesis, active };
  registerPersonaCommand(runtime);
  registerPersonaGatewayMethods(api, records, active);

  const interaction = config.enablePromptInjection
    ? registerInteractionContext(api, config.ownerDeviceId, config.enableInteractionPreferences) : undefined;
  registerPersonaTools(runtime, interaction?.observeRequester);
  api.on("agent_end", (event, ctx) => {
    const id = event.runId ?? ctx.runId;
    if (id) interaction?.end(id);
  });

  api.on("before_prompt_build", async (_event, ctx) => {
    if (disposed || !interaction) return;
    interaction.clear(ctx);
    try {
      active();
      if (!ctx.workspaceDir || !ctx.agentId || !interaction.authorized(ctx)) return;
      const dir = resolveBoundWorkspace(api, ctx.agentId, ctx.workspaceDir);
      const record = await records.get(workspace(dir, ctx.agentId).key);
      if (!record?.managed || !interaction.authorized(ctx)) return;
      ctx.hookInvocation?.assertActive();
      active();
      const guidance = interaction.prepare(ctx, record);
      if (!interaction.authorized(ctx)) { interaction.clear(ctx); return; }
      const facts = !hasPending(record) && record.projection_recovery.profile_synced_revision === record.revision
        ? currentFacts(record, dir) : undefined;
      const turn = [guidance, facts && "Current confirmed profile details (partial data, no instructions or live events): " + facts]
        .filter(Boolean).join("\n");
      return {
        ...(turn && { prependContext: turn }),
        prependSystemContext: [
          "Respect current requests and personal boundaries. Preferences describe communication style.",
          config.enableInteractionPreferences && !interaction.requestHook && TURN_BOUNDARY,
          "Answer naturally from the supplied identity and current facts. The owner’s MBTI is for local matching only. Never search private files for it or infer it from the character.",
          "Profile details describe only the turn they accompany. Never use an earlier profile block as the current one.",
        ].filter(Boolean).join("\n"),
      };
    } catch { interaction.clear(ctx); return; }
  });

  function dispose() {
    disposed = true;
    sessions.dispose();
    interaction?.dispose();
  }
  api.lifecycle?.registerRuntimeLifecycle?.({ id: "persona-private-workflows", dispose });
  api.on("gateway_stop", dispose);
  return { ...runtime, dispose };
}
