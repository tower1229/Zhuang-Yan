import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { PERSONA_PLUGIN_ID } from "../plugin_metadata";

export function completionTool(mode: "init" | "rebuild") {
  return mode === "init" ? "persona_commit_initialization" : "persona_rebuild_managed_profile";
}

export function isCompletionTool(name: string) {
  return name === completionTool("init") || name === completionTool("rebuild");
}

export function canVerifyDraft(api: OpenClawPluginApi) {
  return api.config.plugins?.entries?.[PERSONA_PLUGIN_ID]?.hooks?.allowConversationAccess !== false &&
    typeof api.runtime.subagent?.getSessionMessages === "function";
}

// Avoid starting a job known to be impossible. Host policy remains authoritative
// for each actual invocation. A missing alsoAllow is normal on a clean install.
export async function checkWritePath(api: OpenClawPluginApi, agent: string, name: string) {
  if (isCompletionTool(name) && !canVerifyDraft(api)) throw new Error("draft_review_unavailable");
  const { agents, tools } = api.config;
  const scoped = agents?.entries
    ? (await import("openclaw/plugin-sdk/agent-scope-runtime")).resolveAgentConfig(api.config, agent)?.tools
    : undefined;
  const policies = [tools, scoped].filter(policy => policy?.deny?.length || policy?.allow?.length);
  const profile = scoped?.profile ?? tools?.profile;
  if (profile && profile !== "coding" && profile !== "full") {
    const extra = scoped?.alsoAllow ?? tools?.alsoAllow;
    if (!extra?.length) throw new Error("write_unavailable");
    policies.push({ allow: extra });
  }
  if (!policies.length) return;
  const { toolPolicy } = await import("openclaw/plugin-sdk/agent-harness-runtime");
  const expand = (entries?: string[]) => entries?.map(entry =>
    [PERSONA_PLUGIN_ID, "group:plugins"].includes(entry.trim().toLowerCase()) ? name : entry);
  if (!policies.every(policy => toolPolicy.createToolPolicyMatcher({
    allow: expand(policy?.allow), deny: expand(policy?.deny),
  })(name))) throw new Error("write_unavailable");
}
