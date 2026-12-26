import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { validatePersonaPatchV1 } from "../contracts/patch_validator";
import { isPlainRecord, readOptionalString } from "../lib/guards";
import type { PersonaLifecycleService } from "./persona_lifecycle_service";
import { resolveAgentId, resolveWorkspaceDir } from "./workspace_resolver";

export const PERSONA_AFTER_TOOL_CALL_PROTOCOL = "after_tool_call_v2" as const;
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
  | { status: "committed"; idempotent: boolean; revision: number; synced_files: string[] };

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

  return {
    protocol: PERSONA_AFTER_TOOL_CALL_PROTOCOL,
    transition_event_id: transitionEventId,
    patch: effect.patch,
    patch_digest: patchDigest,
    workspace_dir: readOptionalString(effect.workspace_dir),
    agent_id: readOptionalString(effect.agent_id),
  };
}

/**
 * Handles OpenClaw `after_tool_call` events emitted by Her (`timeline_transition`)
 * across all 6 closed persona evolution domains (`relocation`, `career_change`,
 * `durable_rhythm_change`, `appearance_style_shift`, `living_environment_change`,
 * `durable_habit_change`).
 * Uses single-CAS `applyDirectEffectAndSync` inside the per-workspace queue:
 * zero orphan receipts, zero TOCTOU window, silent skip on unmanaged workspaces,
 * and warn-only degradation on errors so the main agent turn is never disrupted.
 */
export async function handleTimelineAfterToolCall(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  event: AfterToolCallEventLike;
  ctx?: AfterToolCallContextLike;
}): Promise<AfterToolCallHandleResult> {
  const { api, lifecycleService, event, ctx } = deps;

  try {
    if (event.error) {
      return { status: "skipped", reason: "tool_error" };
    }

    const effect = extractPersonaEffectFromToolResult(event.result);
    if (!effect) {
      return { status: "skipped", reason: "no_persona_effect" };
    }

    const validation = validatePersonaPatchV1(effect.patch);
    if (!validation.ok) {
      api.logger?.warn?.(
        `persona after_tool_call rejected invalid patch (${effect.transition_event_id}): ${validation.reason}`,
      );
      return { status: "rejected", reason: validation.reason };
    }

    if (validation.digest !== effect.patch_digest) {
      api.logger?.warn?.(
        `persona after_tool_call rejected patch_digest mismatch (${effect.transition_event_id}): expected ${validation.digest}, got ${effect.patch_digest}`,
      );
      return { status: "rejected", reason: "patch_digest_mismatch" };
    }

    const agentId = resolveAgentId({
      agentId: ctx?.agentId || effect.agent_id,
      sessionKey: ctx?.sessionKey,
    });
    const workspaceDir = resolveWorkspaceDir(api, {
      workspaceDir: effect.workspace_dir,
      agentId,
      sessionKey: ctx?.sessionKey,
    });

    const res = await lifecycleService.applyDirectEffectAndSync({
      workspaceDir,
      agentId,
      transitionEventId: effect.transition_event_id,
      patch: effect.patch,
      patchDigest: effect.patch_digest,
    });

    if (res.status === "unavailable") {
      return { status: "skipped", reason: "unmanaged_workspace" };
    }

    if (res.status !== "committed") {
      api.logger?.warn?.(
        `persona after_tool_call rejected (${effect.transition_event_id}): ${res.reason}`,
      );
      return { status: "rejected", reason: res.reason };
    }

    return {
      status: "committed",
      idempotent: res.idempotent,
      revision: res.revision,
      synced_files: res.synced_files,
    };
  } catch (error) {
    api.logger?.warn?.(
      `persona after_tool_call failed safely: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { status: "rejected", reason: "unexpected_error" };
  }
}
