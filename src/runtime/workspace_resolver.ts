import type { OpenClawPluginApi, OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import { type Scope } from "../interview/interview_state";
import { stamp } from "../profile/workspace_files";
import { workspace } from "../storage/lifecycle_records";
import { toolOwner } from "./interaction_scope";

export function resolveBoundWorkspace(api: OpenClawPluginApi, agentId: string, claim?: string) {
  if (!agentId || !api.config) throw new Error("Missing agent");
  const dir = api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId);
  const ws = workspace(dir, agentId);
  if (claim !== undefined && workspace(claim, agentId).key !== ws.key) throw new Error("Workspace mismatch");
  return ws.dir;
}

export type Command = Parameters<Parameters<OpenClawPluginApi["registerCommand"]>[0]["handler"]>[0];
type Requester = {
  agentId?: string; sessionKey?: string; sessionId?: string; senderId?: string;
  channel?: string; accountId?: string; senderIsOwner?: boolean; workspaceDir?: string;
};

export function supportedRoute(agent?: string, key?: string, channel?: string) {
  if (channel && channel !== "webchat") return false;
  if (!agent || !key) return true; // Discovery may precede session binding.
  const prefix = "agent:" + agent + ":";
  if (!key.startsWith(prefix)) return false;
  const route = key.slice(prefix.length);
  return route === "main" || /^dashboard:[a-f0-9-]+$/i.test(route);
}

export function ownerScope(api: OpenClawPluginApi, request: Requester, assert: () => void): Scope {
  const { agentId, sessionId, sessionKey, channel, senderId, accountId } = request;
  if (!agentId || !sessionId || !sessionKey || !senderId || channel !== "webchat" || request.senderIsOwner !== true ||
      !supportedRoute(agentId, sessionKey, channel)) throw new Error("Owner webchat required");
  assert();
  const current = () => workspace(resolveBoundWorkspace(api, agentId, request.workspaceDir), agentId);
  const ws = current();
  const owner = stamp([ws.key, sessionKey, sessionId, senderId, channel, accountId ?? ""]);
  return { owner, ws, guard() {
    assert();
    if (current().key !== ws.key) throw new Error("Agent binding changed");
  } };
}

export function commandScope(api: OpenClawPluginApi, ctx: Command, active: () => void) {
  return ownerScope(api, ctx, () => {
    active();
    if (ctx.senderIsOwner !== true || !ctx.isAuthorizedSender || !ctx.assertOwnerCurrent || ctx.messageThreadId != null ||
        ctx.threadParentId) throw new Error("Missing command authority");
    ctx.assertOwnerCurrent();
  });
}

export function toolScope(api: OpenClawPluginApi, ctx: OpenClawPluginToolContext, active: () => void) {
  return ownerScope(api, {
    agentId: ctx.agentId, sessionId: ctx.sessionId, sessionKey: ctx.sessionKey, channel: ctx.messageChannel,
    senderId: ctx.requesterSenderId, accountId: ctx.agentAccountId, senderIsOwner: ctx.senderIsOwner, workspaceDir: ctx.workspaceDir,
  }, () => {
    active();
    if (!ctx.runId || !ctx.workspaceDir || !ctx.assertInvocationCurrent ||
        !toolOwner(ctx) || ctx.inputProvenance?.kind !== "external_user" || ctx.memoryFlush ||
        (ctx.memoryAudience && !ctx.assertMemoryAudienceCurrent)) throw new Error("Untrusted invocation");
    ctx.assertInvocationCurrent();
    ctx.assertMemoryAudienceCurrent?.();
  });
}
