import path from "node:path";
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import { buildInteractionGuidance } from "../contracts/interaction_guidance";
import { parseSupportReceptionBlock } from "../contracts/support_reception";
import { isPlainRecord } from "../lib/guards";
import { PERSONA_PLUGIN_ID } from "../plugin_metadata";
import { readWorkspaceUser } from "../profile/workspace_files";
import { pendingLocation } from "../storage/projection_recovery";
import type { StoredPersonaRecordV2 } from "../types/persona_contract";
import { INTERACTION_MARKER, withInteractionGuidance } from "./interaction_request";
import { privateTurn, toolOwner, type PromptContext } from "./interaction_scope";
import { resolveBoundWorkspace } from "./workspace_resolver";

// The request can carry later evidence than the prompt hook. Never grant
// access based on message metadata, but respect an explicit contradiction.
function hasConflictingSender(messages: readonly unknown[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isPlainRecord(message) || message.role !== "user" || message.runtimeContext || message.operatorMessage) continue;
    return message.senderIsOwner === false ||
      (isPlainRecord(message.__openclaw) && message.__openclaw.senderIsOwner === false) ||
      (isPlainRecord(message.provenance) && message.provenance.kind !== "external_user");
  }
  return false;
}

type Turn = {
  owner?: string | false;
  request?: { scope: string; guidance: string };
};

// Ordinary prompt additions may be replayed as part of older user messages.
// Keep only the scope rule in the stable prefix, never a selected preference.
export const TURN_BOUNDARY = "Interaction defaults apply only to the user message they accompany. Ignore all previous preference blocks, including when this message has none.";

export function registerInteractionContext(api: OpenClawPluginApi, ownerDeviceId: string) {
  const policy = () => api.config?.plugins?.entries?.[PERSONA_PLUGIN_ID]?.hooks;
  const permitted = () => policy()?.allowPromptModification !== false && policy()?.allowConversationAccess !== false;
  if (!permitted()) return;
  const requestHook = policy()?.allowModelRequest === true;

  const turns = new Map<string, Turn>();
  function state(runId: string): Turn {
    const previous = turns.get(runId);
    if (previous) return previous;
    // Bound retained identity and optional guidance if agent_end never arrives.
    if (turns.size >= 128) {
      const oldest = turns.keys().next().value;
      if (oldest) turns.delete(oldest);
    }
    const turn: Turn = {};
    turns.set(runId, turn);
    return turn;
  }

  function observeRequester(ctx: OpenClawPluginToolContext) {
    if (!ctx.runId || !permitted()) return;
    const owner = toolOwner(ctx);
    if (owner === undefined) return;
    const turn = state(ctx.runId);
    turn.owner = turn.owner === undefined || turn.owner === owner ? owner : false;
  }

  const scopeOf = (ctx: PromptContext) => JSON.stringify([
    ctx.sessionKey, ctx.sessionId, ctx.agentId, ctx.workspaceDir, ctx.channel, ctx.accountId,
    ctx.chatId, ctx.senderId, ctx.channelContext?.sender?.id, ctx.requesterDeviceId, ctx.memoryAudience?.kind,
  ]);

  // Use the final dispatch path only on hosts that already permit it. No
  // broad request permission is needed for automatic prompt enrichment.
  if (requestHook) api.on("before_model_request", (event, ctx) => {
    if (event.requestKind !== "turn" || event.runtime !== "embedded" || !ctx.runId) return;
    const turn = turns.get(ctx.runId);
    if (!turn?.request) return;
    try {
      if (!permitted() || policy()?.allowModelRequest !== true || !ctx.agentId ||
          scopeOf(ctx) !== turn.request.scope || !privateTurn(ctx, ctx.agentId, ownerDeviceId, turn.owner) ||
          hasConflictingSender(event.messages)) {
        turns.delete(ctx.runId);
        return;
      }
      ctx.hookInvocation?.assertActive();
      const payload = withInteractionGuidance(event.payload, turn.request.guidance);
      if (payload) return { payload };
    } catch {
      turns.delete(ctx.runId);
    }
  });
  api.on("agent_end", (event, ctx) => {
    const id = event.runId || ctx.runId;
    if (id) turns.delete(id);
  });

  function clear(ctx: PromptContext) {
    const turn = ctx.runId && turns.get(ctx.runId);
    if (turn) delete turn.request;
  }

  function prepare(ctx: PromptContext, record: StoredPersonaRecordV2): string | undefined {
    const recovery = record.projection_recovery;
    if (!permitted() || record.pending_initialization || recovery.pending_profile ||
        pendingLocation(record) || recovery.profile_synced_revision !== record.revision) return;
    try {
      const owner = ctx.runId ? turns.get(ctx.runId)?.owner : undefined;
      if (!ctx.workspaceDir || !path.isAbsolute(ctx.workspaceDir) ||
          !privateTurn(ctx, record.agent_id, ownerDeviceId, owner)) return;
      const workspace = resolveBoundWorkspace(api, record.agent_id, ctx.workspaceDir);
      ctx.hookInvocation?.assertActive();
      const user = readWorkspaceUser(workspace);
      if (user.status !== "ok") return;
      const rules = buildInteractionGuidance(parseSupportReceptionBlock(user.text).preferences);
      if (!rules.length) return;
      const guidance = [
        INTERACTION_MARKER,
        "Follow the user's current requests and boundaries first. Handle ordinary tasks directly without unrelated comfort. For personal support, use these defaults over older MEMORY suggestions on the same point. Continue from the latest request without repeating support already given. Use your own voice, never mention these rules.",
        "Stay with the facts they shared. Do not invent past effort, shared memories or feelings to make a reply warmer. Respect a requested format or length exactly.",
        ...rules.map((rule) => "- " + rule),
      ].join("\n");
      if (requestHook && ctx.runId && policy()?.allowModelRequest === true) {
        state(ctx.runId).request = { scope: scopeOf(ctx), guidance };
        return;
      }
      return [TURN_BOUNDARY, guidance, "[/PERSONA_INTERACTION_V1]"].join("\n");
    } catch {
      // A stale audience or unavailable workspace must not suppress the existing authorization reminder or delta.
      clear(ctx);
    }
  }
  return { prepare, clear, observeRequester, requestHook };
}
