import type { OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import { validatePersonaPatchV1 } from "../contracts/patch_validator";
import { token, type Scope } from "../interview/interview_state";
import { reviewed } from "../interview/draft_turns";
import { only } from "../interview/workflow";
import { basis } from "../profile/workspace_draft";
import { stamp } from "../profile/workspace_files";
import { hasPending } from "../storage/projection_recovery";
import type { Runtime } from "./context";
import { changeDraft } from "./persona_lifecycle_service";
import { completionTool } from "./tool_policy";
import { report } from "./workspace_projection";

export async function adopt(runtime: Runtime, scope: Scope, ctx: OpenClawPluginToolContext,
  tool: string, signal?: AbortSignal) {
  const { synthesis, lifecycle } = runtime;
  const { sessions, records } = synthesis;
  const { ws, guard } = scope;
  const request = stamp([scope.owner, ctx.runId, tool]);
  const check = async () => {
    const state = await sessions.read(scope);
    if (!state) {
      const record = await records.get(ws.key);
      if (record && record.projection_recovery.last_receipt?.request === request) {
        return { replay: hasPending(record) ? await lifecycle.recover(ws, guard) : report(record) };
      }
      throw new Error("no_interview");
    }
    if (!state.draft || completionTool(state.mode) !== tool || !synthesis.valid(state) ||
        state.draft.kind !== state.mode || !state.presented) throw new Error("show_current_draft");
    if (state.draft.basis !== basis(await records.get(ws.key))) throw new Error("show_current_draft");
    if (state.synthesis?.status !== "completed") throw new Error("review_incomplete");
    return { state, draft: state.draft };
  };
  const current = await records.run(ws, guard, check);
  if (current.replay) return current.replay;
  if (!await reviewed(runtime.api, ctx, current.state.presented)) throw new Error("show_current_draft");
  guard();
  if (current.draft.review === "unavailable") {
    await synthesis.generate(scope, token(current.state), { resume: true, signal });
  }
  return records.run(ws, guard, async () => {
    const latest = await check();
    if (latest.replay) return latest.replay;
    const { state, draft } = latest;
    if (draft.id !== current.draft.id || token(state) !== token(current.state)) throw new Error("show_current_draft");
    if (draft.review !== "passed" && !(draft.review === "disabled" && !runtime.config.enableLlmQualityReview &&
        !state.rejected.length)) throw new Error("review_incomplete");
    const outcome = await lifecycle.commit(ws, { ...draft, request }, guard);
    try { await sessions.save(scope, state); } catch {
      // A durable receipt also expires this interview on its next read.
      return { ...outcome, interview_cleanup: "pending" };
    }
    return outcome;
  });
}

export async function evolve(runtime: Runtime, scope: Scope, raw: Record<string, unknown>) {
  only(raw, "patch", "expected_revision");
  const { ws, guard } = scope;
  const { records } = runtime.synthesis;
  const revision = raw.expected_revision;
  const valid = validatePersonaPatchV1(raw.patch);
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 || !valid.ok) {
    throw new Error("invalid_change");
  }
  const record = await records.get(ws.key);
  if (!record?.managed) throw new Error("unmanaged");
  const id = stamp([ws.key, revision, valid.patch.type, valid.digest]);
  const prior = await records.history.find(record, id);
  if (hasPending(record)) {
    const pending = await runtime.lifecycle.recover(ws, guard);
    if (pending.synchronized !== true) return { ...pending, changeApplied: !!prior, code: "pending_projection" };
  }
  if (prior) return { status: "already_committed", revision: prior.revision, idempotent: true };
  const current = await records.get(ws.key);
  if (!current || current.revision !== revision) return { status: "stale_revision", revision: current?.revision };
  try {
    const draft = changeDraft(ws, current, Number.MAX_SAFE_INTEGER, id, revision, valid.patch);
    return await runtime.lifecycle.commit(ws, draft, guard);
  } catch (error) {
    if ((error as Error).message === "No change") return { status: "unchanged", revision };
    throw error;
  }
}
