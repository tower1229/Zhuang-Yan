import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { registerPersonaCommand } from "../commands/persona_command";
import {
  buildEvolutionDeltaPromptNote,
  detectExplicitInitIntent,
  InterviewStateManager,
} from "../interview/interview_state";
import {
  PERSONA_INTERVIEW_NAMESPACE,
  PERSONA_LIFECYCLE_NAMESPACE,
  PERSONA_SESSION_EXTENSION_NAMESPACE,
  resolvePersonaPluginConfig,
} from "../plugin_metadata";
import { listExistingWorkspaceTargets } from "../profile/workspace_files";
import type { LlmCompleteRuntimeLike } from "../quality/quality_gate";
import {
  PersonaRpcHandlers,
  registerPersonaGatewayMethods,
} from "../rpc/gateway_methods";
import {
  KeyedStoreV2Like,
  openRetainedKeyedStore,
} from "../storage/keyed_store_adapter";
import { PersonaStateStore } from "../storage/persona_state_store";
import { createPersonaTools } from "../tools/persona_tools";
import type {
  InterviewSessionState,
  StoredPersonaRecordV2,
} from "../types/persona_contract";
import {
  handleTimelineAfterToolCall,
  TIMELINE_TRANSITION_TOOL_NAME,
} from "./after_tool_call_effect";
import { PersonaLifecycleService } from "./persona_lifecycle_service";
import { resolveAgentId, resolveWorkspaceDir } from "./workspace_resolver";

const CRITICAL_WRITE_TOOL_NAMES = new Set<string>([
  "persona_commit_initialization",
  "persona_rebuild_managed_profile",
]);

function extractLastUserText(event: {
  prompt?: string;
  currentUserMessage?: string;
  messages?: unknown[];
}): string {
  if (typeof event.currentUserMessage === "string" && event.currentUserMessage.trim()) {
    return event.currentUserMessage.trim();
  }
  if (typeof event.prompt === "string" && event.prompt.trim()) {
    return event.prompt.trim();
  }
  const messages = event.messages;
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i] as { role?: unknown; content?: unknown; text?: unknown } | null;
    if (!msg || msg.role !== "user") continue;
    if (typeof msg.content === "string" && msg.content.trim()) return msg.content.trim();
    if (typeof msg.text === "string" && msg.text.trim()) return msg.text.trim();
    if (Array.isArray(msg.content)) {
      const joined = msg.content
        .map((part) =>
          typeof part === "string"
            ? part
            : part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
              ? (part as { text: string }).text
              : "",
        )
        .filter(Boolean)
        .join("\n")
        .trim();
      if (joined) return joined;
    }
  }
  return "";
}

export interface RegisteredPersonaRuntime {
  stateStore: PersonaStateStore;
  lifecycleService: PersonaLifecycleService;
  interviewManager: InterviewStateManager;
  rpcHandlers: PersonaRpcHandlers;
}

export function registerPersonaV2Plugin(
  api: OpenClawPluginApi,
  overrides?: {
    lifecycleStore?: KeyedStoreV2Like<StoredPersonaRecordV2>;
    interviewStore?: KeyedStoreV2Like<InterviewSessionState>;
    pluginRootDir?: string;
  },
): RegisteredPersonaRuntime {
  const runtimeCfg = resolvePersonaPluginConfig(api.pluginConfig);
  const lifecycleKeyedStore =
    overrides?.lifecycleStore ??
    openRetainedKeyedStore<StoredPersonaRecordV2>(api, PERSONA_LIFECYCLE_NAMESPACE);
  const interviewKeyedStore =
    overrides?.interviewStore ??
    openRetainedKeyedStore<InterviewSessionState>(api, PERSONA_INTERVIEW_NAMESPACE);

  const stateStore = new PersonaStateStore(lifecycleKeyedStore);
  const lifecycleService = new PersonaLifecycleService({
    stateStore,
    logger: api.logger,
  });
  const interviewManager = new InterviewStateManager(
    interviewKeyedStore,
    overrides?.pluginRootDir,
  );
  const llmRuntime = api.runtime?.llm as unknown as LlmCompleteRuntimeLike | undefined;

  // 1. Register Gateway WS RPC methods (for operator / CLI / Control UI)
  const rpcHandlers = registerPersonaGatewayMethods({
    api,
    lifecycleService,
    receiptTtlMs: runtimeCfg.receiptTtlMs,
  });

  // Warm persisted interview sessions into synchronous projection cache after restarts.
  interviewManager.warmupCache().catch((error) => {
    api.logger?.debug?.(
      `persona interview cache warmup skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  // 2. Register Session Extension for phased interview state projection & cleanup
  if (typeof api.session?.state?.registerSessionExtension === "function") {
    api.session.state.registerSessionExtension({
      namespace: PERSONA_SESSION_EXTENSION_NAMESPACE,
      description:
        "Phased persona initialization/rebuild interview state owned by persona-plugin v2.",
      project(ctx) {
        const sessionKey = (ctx as { sessionKey?: string } | undefined)?.sessionKey;
        if (!sessionKey) return undefined;
        return interviewManager.getCachedProjection(sessionKey) as unknown as ReturnType<
          NonNullable<
            Parameters<OpenClawPluginApi["session"]["state"]["registerSessionExtension"]>[0]["project"]
          >
        >;
      },
      async cleanup({ sessionKey }) {
        if (sessionKey) {
          await interviewManager.clearSession(sessionKey);
        }
      },
    });
  }

  // 3. Register Zero-LLM /persona command
  registerPersonaCommand({ api, lifecycleService, interviewManager });

  // 4. Critical human approval gate on destructive/authoritative persona initialization & rebuild tools
  api.on("before_tool_call", async (event) => {
    if (!CRITICAL_WRITE_TOOL_NAMES.has(event.toolName)) return undefined;
    const rebuilding = event.toolName === "persona_rebuild_managed_profile";
    return {
      requireApproval: {
        title: rebuilding ? "重建人物小传与受管档案" : "初始化人物小传与受管档案",
        description: rebuilding
          ? "将重建受管 PersonaContractV1（openKeyedStoreV2），重写 persona/PERSONA_PROFILE.md、SOUL.md、MEMORY.md、USER.md，并仅定点更新 IDENTITY.md 受管字段（保留 Avatar 等第三方字段）。"
          : "将创建受管 PersonaContractV1（openKeyedStoreV2），写入 persona/PERSONA_PROFILE.md、SOUL.md、MEMORY.md、USER.md，并仅定点更新 IDENTITY.md 受管字段。",
        severity: "critical",
        allowedDecisions: ["allow-once", "deny"],
        timeoutMs: 120_000,
        timeoutReason:
          "Persona initialization/rebuild approval timed out; denied by default.",
      },
    };
  });

  // 5. Native OpenClaw after_tool_call listener for Her (`timeline_transition`) automatic persona evolution
  api.on(
    "after_tool_call",
    async (event, ctx) => {
      await handleTimelineAfterToolCall({
        api,
        lifecycleService,
        event,
        ctx,
      });
    },
    { matcher: [TIMELINE_TRANSITION_TOOL_NAME] },
  );

  // 6. Phased interview prompt injection + lightweight post-evolution stable-fact delta
  api.on(
    "before_prompt_build",
    async (event, ctx) => {
      if (!runtimeCfg.enablePromptInjection) return undefined;
      try {
        const workspaceDir = resolveWorkspaceDir(api, ctx);
        const agentId = resolveAgentId(ctx);
        const sessionKey = ctx?.sessionKey || `agent:${agentId}:main`;

        const interview = await interviewManager.getState(sessionKey);
        if (interview?.active) {
          return {
            prependSystemContext: interviewManager.buildActiveInterviewInjection(
              interview,
              workspaceDir,
            ),
          };
        }

        const userText = extractLastUserText(event);
        const explicitIntent = detectExplicitInitIntent(userText);
        if (explicitIntent) {
          const existing = listExistingWorkspaceTargets(workspaceDir);
          return {
            prependSystemContext: [
              `[PERSONA_INIT_TRIGGER mode=${explicitIntent.mode} language=${explicitIntent.language}]`,
              `The user explicitly requested persona ${explicitIntent.mode}. Call persona_interview_advance({ action: "start", mode: "${explicitIntent.mode}", language: "${explicitIntent.language}" }) first before asking interview questions.`,
              existing.length > 0
                ? `Existing workspace targets detected (${existing.join(", ")}); overwrite confirmation is required at Step 0.`
                : "No existing workspace targets; interview starts at Step 1.",
            ].join("\n"),
          };
        }

        const record = await lifecycleService.getRecord(workspaceDir, agentId);
        const deltaNote = buildEvolutionDeltaPromptNote(record);
        if (deltaNote) {
          return { prependSystemContext: deltaNote };
        }
        return undefined;
      } catch (error) {
        api.logger?.debug?.(
          `persona before_prompt_build degraded: ${error instanceof Error ? error.message : String(error)}`,
        );
        return undefined;
      }
    },
    { priority: 0 },
  );

  // 7. Register the 5 Persona lifecycle tools
  api.registerTool((ctx) => {
    const workspaceDir = resolveWorkspaceDir(api, ctx);
    const agentId = resolveAgentId(ctx);
    const sessionKey = ctx?.sessionKey || `agent:${agentId}:main`;

    return createPersonaTools({
      workspaceDir,
      agentId,
      sessionKey,
      lifecycleService,
      interviewManager,
      runtimeCfg,
      llmRuntime,
    });
  });

  return { stateStore, lifecycleService, interviewManager, rpcHandlers };
}
