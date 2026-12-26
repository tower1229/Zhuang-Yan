import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { isPlainRecord, readOptionalString } from "../lib/guards";
import { PERSONA_AFTER_TOOL_CALL_PROTOCOL } from "../plugin_metadata";
import type { PersonaLifecycleService } from "./persona_lifecycle_service";
import { resolveAgentId, resolveBoundWorkspace } from "./workspace_resolver";

export { PERSONA_AFTER_TOOL_CALL_PROTOCOL };
export const TIMELINE_TRANSITION_TOOL_NAME = "timeline_transition" as const;

export interface AfterToolCallPersonaEffect {
  protocol: typeof PERSONA_AFTER_TOOL_CALL_PROTOCOL;
  transition_event_id: string;
  patch: unknown;
  patch_digest: string;
  workspace_dir?: string;
  agent_id?: string;
}

export interface AfterToolCallEventLike {
  toolName: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

export interface AfterToolCallContextLike {
  agentId?: string;
  sessionKey?: string;
}

export type AfterToolCallHandleResult =
  | { status: "skipped"; reason: string }
  | { status: "rejected"; reason: string }
  | { status: "committed"; idempotent: boolean; revision: number; current_revision: number; synced_files: string[]; projection_warning?: string };

function extractResultPayload(result: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(result)) return null;
  if (isPlainRecord(result.details)) return result.details;

  if (Array.isArray(result.content)) {
    const first = result.content[0];
    if (isPlainRecord(first) && typeof first.text === "string" && first.text.trim()) {
      try {
        const parsed = JSON.parse(first.text);
        if (isPlainRecord(parsed)) return parsed;
      } catch {
        return null;
      }
    }
  }

  if (result.ok === true && isPlainRecord(result.transition)) {
    return result;
  }
  return null;
}

function extractPersonaEffectFromToolResult(
  result: unknown,
): AfterToolCallPersonaEffect | null {
  const payload = extractResultPayload(result);
  if (!payload || payload.ok !== true) return null;

  const transition = payload.transition;
  if (!isPlainRecord(transition)) return null;

  const effect = transition.persona_effect;
  if (!isPlainRecord(effect) || effect.protocol !== PERSONA_AFTER_TOOL_CALL_PROTOCOL) {
    return null;
  }

  const transitionEventId = readOptionalString(effect.transition_event_id);
  const patchDigest = readOptionalString(effect.patch_digest);
  if (!transitionEventId || !patchDigest) return null;
  const workspace = readOptionalString(effect.workspace_dir);
  const agent = readOptionalString(effect.agent_id);
  if ((effect.workspace_dir !== undefined && !workspace) ||
      (effect.agent_id !== undefined && !agent)) return null;

  return {
    protocol: PERSONA_AFTER_TOOL_CALL_PROTOCOL,
    transition_event_id: transitionEventId,
    patch: effect.patch,
    patch_digest: patchDigest,
    workspace_dir: workspace,
    agent_id: agent,
  };
}

/** Bind the timeline event to the host's agent. The store validates the patch and digest before CAS. */
export async function handleTimelineAfterToolCall(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  event: AfterToolCallEventLike;
  ctx?: AfterToolCallContextLike;
}): Promise<AfterToolCallHandleResult> {
  const { api, lifecycleService, event, ctx } = deps;

  try {
    if (event.toolName !== TIMELINE_TRANSITION_TOOL_NAME) {
      return { status: "skipped", reason: "unrelated_tool" };
    }
    if (event.error) {
      return { status: "skipped", reason: "tool_error" };
    }

    const effect = extractPersonaEffectFromToolResult(event.result);
    if (!effect) {
      return { status: "skipped", reason: "no_persona_effect" };
    }

    const agentId = resolveAgentId(ctx);
    if (effect.agent_id && effect.agent_id !== agentId) {
      return { status: "rejected", reason: "agent_mismatch" };
    }
    const workspaceDir = resolveBoundWorkspace(api, agentId, effect.workspace_dir);

    const res = await lifecycleService.applyDirectEffectAndSync({
      workspaceDir,
      agentId,
      transitionEventId: effect.transition_event_id,
      patch: effect.patch,
      patchDigest: effect.patch_digest,
    });

    if (res.status === "unavailable" && res.reason === "managed_profile_required") {
      return { status: "skipped", reason: "unmanaged_workspace" };
    }

    if (res.status !== "committed") {
      const detail = res.reason === "patch_digest_mismatch" ? "patch_digest mismatch" : res.reason;
      api.logger?.warn?.(`persona after_tool_call rejected (${effect.transition_event_id}): ${detail}`);
      return { status: "rejected", reason: res.reason };
    }

    return {
      status: "committed",
      idempotent: res.idempotent,
      revision: res.revision,
      current_revision: res.current_revision,
      synced_files: res.synced_files,
      ...(res.projection_warning ? { projection_warning: res.projection_warning } : {}),
    };
  } catch (error) {
    api.logger?.warn?.(
      `persona after_tool_call failed safely: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { status: "rejected", reason: "unexpected_error" };
  }
}
