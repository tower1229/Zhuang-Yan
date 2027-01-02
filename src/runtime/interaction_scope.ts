import type { OpenClawPluginApi, OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import { normalizeWorkspacePath } from "../storage/keyed_store_adapter";

declare const on: OpenClawPluginApi["on"];
export type PromptContext = Parameters<Parameters<typeof on<"before_prompt_build">>[1]>[1];

function externalInput(ctx: Pick<PromptContext, "inputProvenance" | "sessionKey" | "sessionId">, channel?: string) {
  const source = ctx.inputProvenance;
  return !source || (source.kind === "external_user" && !source.jobId && !source.sourceTool && !source.sourceRole &&
    !source.sourceRelation && !source.internalPluginId && (!source.sourceSessionKey || source.sourceSessionKey === ctx.sessionKey) &&
    (!source.originSessionId || source.originSessionId === ctx.sessionId) &&
    (!source.sourceChannel || source.sourceChannel === channel));
}

function matchingDelivery(ctx: OpenClawPluginToolContext) {
  const route = ctx.deliveryContext;
  if (!route) return true;
  if (route.threadId != null || route.deliveryIntent || (route.channel && route.channel !== ctx.messageChannel) ||
      (route.accountId && route.accountId !== (ctx.agentAccountId || "default"))) return false;
  if (!route.to || route.to === ctx.requesterSenderId || route.to === ctx.sessionKey) return true;
  return ctx.messageChannel === "webchat" && (route.to === "webchat" ||
    (route.to === "dashboard" && ctx.sessionKey?.startsWith("agent:" + ctx.agentId + ":dashboard:")));
}

// The public tool factory sees senderIsOwner before the prompt hook. Keep
// only the matching identity for this run, never the tool context or text.
function identity(ctx: Pick<PromptContext, "agentId" | "sessionKey" | "sessionId" | "workspaceDir">,
  channel?: string, account?: string, sender?: string) {
  if (!ctx.agentId || !ctx.sessionKey || !ctx.sessionId || !ctx.workspaceDir || !channel || !sender?.trim()) return;
  return JSON.stringify([ctx.agentId, ctx.sessionKey, ctx.sessionId, normalizeWorkspacePath(ctx.workspaceDir),
    channel, account || "default", sender]);
}

export function toolOwner(ctx: OpenClawPluginToolContext): string | false | undefined {
  if (ctx.senderIsOwner === false || ctx.sandboxed || ctx.backgroundRun || ctx.memoryFlush ||
      !matchingDelivery(ctx) || !externalInput(ctx, ctx.messageChannel)) return false;
  if (ctx.memoryAudience && (ctx.memoryAudience.kind !== "owner-private" || ctx.memoryAudience.agentId !== ctx.agentId)) return false;
  if (ctx.senderIsOwner !== true) return;
  return identity(ctx, ctx.messageChannel, ctx.agentAccountId, ctx.requesterSenderId);
}

export function privateTurn(ctx: PromptContext, agentId: string, devicePin: string, owner?: string | false): boolean {
  if (owner === false || ctx.agentId !== agentId || ctx.trigger !== "user" || ctx.jobId || ctx.sandboxed || ctx.readOnly ||
      ctx.turnTainted || ctx.hookInvocation?.cacheOnly || !externalInput(ctx, ctx.channel)) return false;
  const { sender, chat } = ctx.channelContext ?? {};
  if (sender?.id && ctx.senderId && sender.id !== ctx.senderId) return false;
  if (chat?.type && chat.type !== "direct" && chat.type !== "private") return false;
  if (ctx.messageProvider && ctx.channel && ctx.messageProvider !== ctx.channel) return false;
  const senderId = ctx.senderId ?? sender?.id;
  if (owner && owner !== identity(ctx, ctx.channel, ctx.accountId, senderId)) return false;
  const prefix = `agent:${agentId}:`;
  if (!ctx.sessionKey?.startsWith(prefix)) return false;
  const route = ctx.sessionKey.slice(prefix.length);
  if (/(?:^|:)(?:group|channel|thread|topic|cron|subagent)(?=:|$)/i.test(route)) return false;
  const isDashboard = /^dashboard:[0-9a-f-]+$/i.test(route);
  const isDashboardWebchat = isDashboard && (!ctx.channel || ctx.channel === "webchat");
  const isMainWebchat = route === "main" && ctx.channel === "webchat";
  const isAllowedChatId = (id: string) =>
    id === ctx.sessionKey ||
    id === senderId ||
    (isDashboardWebchat && (id === "webchat" || id === "dashboard")) ||
    (isMainWebchat && id === "webchat");
  if ([ctx.chatId, chat?.id].some((id) => id && !isAllowedChatId(id))) return false;
  if (route !== "main" && !isDashboard) {
    // OpenClaw supports per-peer, per-channel-peer and per-account-channel-peer DMs.
    const direct = /^(?:([^:]+):(?:([^:]+):)?)?direct:([^:]+)$/.exec(route);
    if (!direct || direct[3] !== senderId || (direct[1] && ctx.channel && direct[1] !== ctx.channel) ||
        (direct[2] && direct[2] !== (ctx.accountId || "default"))) return false;
  }

  if (ctx.memoryAudience !== undefined) {
    if (ctx.memoryAudience.kind !== "owner-private" || ctx.memoryAudience.agentId !== agentId ||
        typeof ctx.assertMemoryAudienceCurrent !== "function") return false;
    ctx.assertMemoryAudienceCurrent();
    return true;
  }
  if (isDashboard) {
    const allowedChannelId =
      !ctx.channelId ||
      ctx.channelId === "dashboard" ||
      ctx.channelId === "webchat" ||
      (Boolean(ctx.channel) && ctx.channelId === ctx.channel) ||
      ctx.channelId === ctx.sessionKey;
    return Boolean(
      (devicePin ? ctx.requesterDeviceId === devicePin : Boolean(owner)) &&
      allowedChannelId &&
      (!ctx.chatId || isAllowedChatId(ctx.chatId)) &&
      (!chat?.id || isAllowedChatId(chat.id)) &&
      (!ctx.chatId || !chat?.id || ctx.chatId === chat.id) &&
      Boolean(senderId?.trim()),
    );
  }
  // A known owner can also post in a group. Require a matching private route.
  if (ctx.channel !== "webchat") {
    return Boolean(owner && senderId && (ctx.chatId === senderId || chat?.id === senderId) &&
      (route !== "main" || chat?.type === "direct" || chat?.type === "private"));
  }
  // Main webchat can use the session key or "webchat" as its channelId/chatId.
  // A configured dedicated device pin restricts this fallback even for an owner.
  const allowedMainChatId = (id: string) => id === ctx.sessionKey || id === "webchat";
  return Boolean((devicePin ? ctx.requesterDeviceId === devicePin : owner) &&
    (!ctx.channelId || ctx.channelId === "webchat" || ctx.channelId === ctx.sessionKey) &&
    route === "main" &&
    Boolean(ctx.chatId && allowedMainChatId(ctx.chatId)) &&
    (!chat?.id || allowedMainChatId(chat.id)) &&
    (!chat?.id || ctx.chatId === chat.id) &&
    ctx.senderId?.trim() && ctx.senderId === sender?.id);
}
