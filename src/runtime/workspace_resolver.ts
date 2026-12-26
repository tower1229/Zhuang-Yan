import path from "node:path";
import { normalizeWorkspacePath } from "../storage/keyed_store_adapter";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";

export interface WorkspaceResolveContext {
  workspaceDir?: string;
  agentId?: string;
  sessionKey?: string;
}

export class WorkspaceScopeError extends Error {}

export function resolveAgentId(ctx?: { agentId?: string; sessionKey?: string }): string {
  if (typeof ctx?.agentId === "string" && ctx.agentId.trim()) {
    return ctx.agentId.trim();
  }
  const fromSession = ctx?.sessionKey?.match(/^agent:([^:]+):/)?.[1];
  if (fromSession && fromSession.trim()) {
    return fromSession.trim();
  }
  return "main";
}

/**
 * Resolves the active OpenClaw workspace directory without relying on the
 * non-existent `api.workspaceDir` property in OpenClaw >=2026.12.21.
 */
export function resolveWorkspaceDir(
  api: OpenClawPluginApi,
  ctx?: WorkspaceResolveContext,
): string {
  if (typeof ctx?.workspaceDir === "string" && ctx.workspaceDir.trim()) {
    return path.resolve(ctx.workspaceDir.trim());
  }

  const agentId = resolveAgentId(ctx);
  if (typeof api.runtime?.agent?.resolveAgentWorkspaceDir === "function" && api.config) {
    const resolved = api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId);
    if (resolved?.trim()) return path.resolve(resolved.trim());
    throw new Error("OpenClaw returned an empty agent workspace");
  }

  // Limited hosts without the resolver may only use an unambiguous configured path.
  const agents = api.config?.agents;
  const configured = agents?.entries?.[agentId]?.workspace ??
    (agentId === "main" && Object.keys(agents?.entries ?? {}).every((id) => id === "main")
      ? agents?.defaults?.workspace
      : undefined);
  if (configured?.trim()) {
    const resolved = api.resolvePath?.(configured.trim()) ?? configured.trim();
    if (path.isAbsolute(resolved)) return path.resolve(resolved);
  }
  throw new Error("Unable to resolve the OpenClaw agent workspace");
}

/** Paths from RPC parameters and tool results are assertions, never routing authority. */
export function resolveBoundWorkspace(
  api: OpenClawPluginApi,
  agentId: string,
  claimedPath?: string,
): string {
  const workspaceDir = resolveWorkspaceDir(api, { agentId });
  if (claimedPath && normalizeWorkspacePath(claimedPath) !== normalizeWorkspacePath(workspaceDir)) {
    throw new WorkspaceScopeError("workspace_mismatch");
  }
  return workspaceDir;
}
