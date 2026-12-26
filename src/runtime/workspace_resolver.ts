import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";

export interface WorkspaceResolveContext {
  workspaceDir?: string;
  agentId?: string;
  sessionKey?: string;
}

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

  const defaultWorkspace = (
    api.config as { agents?: { defaults?: { workspace?: string } } } | undefined
  )?.agents?.defaults?.workspace;
  if (typeof defaultWorkspace === "string" && defaultWorkspace.trim()) {
    return path.resolve(defaultWorkspace.trim());
  }

  const agentId = resolveAgentId(ctx);
  try {
    if (typeof api.runtime?.agent?.resolveAgentWorkspaceDir === "function" && api.config) {
      const resolved = api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId);
      if (typeof resolved === "string" && resolved.trim()) {
        return path.resolve(resolved.trim());
      }
    }
  } catch {
    // Fall through to api.resolvePath / process.cwd().
  }

  if (typeof api.resolvePath === "function") {
    return path.resolve(api.resolvePath("."));
  }

  return path.resolve(process.cwd());
}
