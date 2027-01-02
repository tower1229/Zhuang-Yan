import type { OpenClawPluginApi, OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import { isPlainRecord } from "../lib/guards";
import { hash } from "../profile/workspace_files";
import type { InterviewSessionState as State } from "../types/persona_contract";
import { canVerifyDraft } from "../runtime/tool_policy";

const digest = (text: string) => hash(text.replaceAll("\r\n", "\n").trim());

export function presentation(ctx: OpenClawPluginToolContext, text: string, prior?: State["presented"]) {
  if (!ctx.runId) throw new Error("missing_run");
  // An interrupted redisplay must not invalidate the first actual presentation.
  const first = prior?.first ?? prior;
  return { run: ctx.runId, digest: digest(text), at: Date.now(), ...(first && { first }) };
}

function matches(message: unknown, expected: string) {
  if (!isPlainRecord(message) || message.role !== "assistant" ||
      message.stopReason === "error" || message.stopReason === "aborted") return false;
  const text = Array.isArray(message.content) ? message.content.flatMap(p =>
    isPlainRecord(p) && p.type === "text" && typeof p.text === "string" ? [p.text] : []).join("\n") : message.content;
  return typeof text === "string" && digest(text) === expected;
}

/**
 * WebChat commits a source reply as an assistant delivery mirror. Prompt
 * history omits that mirror. Read only the bound session at adoption time.
 */
export async function reviewed(api: OpenClawPluginApi, ctx: OpenClawPluginToolContext, shown: State["presented"]) {
  const { runId, sessionKey } = ctx;
  if (!shown || !runId || !sessionKey || !canVerifyDraft(api)) return false;
  const attempts = [shown, ...(shown.first ? [shown.first] : [])].filter(item => item.run !== runId);
  if (!attempts.length) return false;
  const runs = new Set(attempts.map(item => item.run).filter(run => !run.startsWith("command:")));
  try {
    const { messages, inputReceipts } = await api.runtime.subagent.getSessionMessages({
      sessionKey, limit: 48, inputRunIds: [...runs, runId],
    });
    const input = (run: string) => {
      const receipt = inputReceipts?.find(row => row.runId === run);
      if (receipt?.state !== "consumed") return -1;
      return messages.findIndex(m => isPlainRecord(m) && m.role === "user" &&
        isPlainRecord(m.__openclaw) && m.__openclaw.id === receipt.consumedByEventId);
    };
    const end = input(runId);
    return attempts.some(attempt => {
      const command = attempt.run.startsWith("command:");
      const start = command ? -1 : input(attempt.run);
      if ((!command && start === -1) || end <= start + 1) return false;
      return messages.slice(start + 1, end).some(m => matches(m, attempt.digest) && (!command ||
        (isPlainRecord(m) && typeof m.timestamp === "number" && m.timestamp >= attempt.at)));
    });
  } catch {
    return false;
  }
}
