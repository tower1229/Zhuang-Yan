import { randomUUID } from "node:crypto";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import {
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
} from "../contracts/support_reception";
import { listExistingWorkspaceTargets } from "../profile/workspace_files";
import { drawSample } from "../sampling/persona_sample";
import type { KeyedStoreV2Like } from "../storage/keyed_store_adapter";
import type { InterviewSessionState } from "../types/persona_contract";
import { draftingBrief, readInterviewReference } from "./drafting";
import {
  buildActiveInterviewInjection,
  buildEvolutionDeltaPromptNote,
  detectExplicitInitIntent,
  formatInterviewStartMessage,
  inspectUserMdGaps,
} from "./interview_prompts";
import {
  applyStepAction,
  INTERVIEW_ACTIONS,
  type InterviewAdvanceInput,
  type JumpableInterviewStep,
} from "./interview_transitions";
import { resolvePluginRootDir } from "./mbti_lookup";

export {
  buildEvolutionDeltaPromptNote,
  detectExplicitInitIntent,
  inspectUserMdGaps,
  INTERVIEW_ACTIONS,
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
  type InterviewAdvanceInput,
  type JumpableInterviewStep,
};

export function resolveInterviewStart(
  workspaceDir: string,
  requested: InterviewSessionState["mode"] = "init",
) {
  const existingTargets = listExistingWorkspaceTargets(workspaceDir);
  const mode: InterviewSessionState["mode"] = existingTargets.length > 0 ? "rebuild" : requested;
  return { mode, existingTargets };
}

export const LEGACY_INTERVIEW_MESSAGE =
  "An older interview has no workspace binding. Ask the user to run /persona resume to keep answers or /persona init to restart. Never replay consent.";

export class InterviewStateManager {
  private readonly queue = new KeyedAsyncQueue();
  private readonly store: KeyedStoreV2Like<InterviewSessionState>;
  private readonly cache = new Map<string, InterviewSessionState>();
  private readonly pluginRootDir: string;

  constructor(
    store: KeyedStoreV2Like<InterviewSessionState>,
    pluginRootDir: string = resolvePluginRootDir(),
  ) {
    this.store = store;
    this.pluginRootDir = pluginRootDir;
  }

  private keyForSession(sessionKey: string): string {
    return `interview:${sessionKey}`;
  }

  async warmupCache(): Promise<number> {
    const rows = await this.store.entries();
    let loaded = 0;
    for (const row of rows) {
      if (!row.key.startsWith("interview:")) continue;
      const sessionKey = row.key.slice("interview:".length);
      if (row.value?.active && sessionKey) {
        this.cache.set(sessionKey, structuredClone(row.value));
        loaded += 1;
      }
    }
    return loaded;
  }

  getCachedProjection(sessionKey: string, workspaceKey?: string) {
    const state = this.cache.get(sessionKey);
    if (!state?.active || (workspaceKey && state.workspace_key !== workspaceKey)) return undefined;
    return {
      active: state.active,
      mode: state.mode,
      step: state.step,
      interview_language: state.interview_language,
      human_mbti: state.human_mbti ?? null,
      persona_mbti: state.persona_mbti ?? null,
      persona_name: state.persona_name ?? null,
      persona_age: state.persona_age ?? null,
      overwrite_confirmed: state.overwrite_confirmed,
      updated_at: state.updated_at,
    };
  }

  async getState(sessionKey: string): Promise<InterviewSessionState | undefined> {
    const loaded = await this.store.lookup(this.keyForSession(sessionKey));
    if (loaded?.approval?.status === "pending" && loaded.approval.expires_at <= Date.now()) {
      return { ...loaded, approval: { ...loaded.approval, status: "timeout" } };
    }
    if (loaded) {
      this.cache.set(sessionKey, loaded);
    } else {
      this.cache.delete(sessionKey);
    }
    return loaded ? structuredClone(loaded) : undefined;
  }

  private async saveState(
    sessionKey: string,
    state: InterviewSessionState,
  ): Promise<InterviewSessionState> {
    const stamped = JSON.parse(
      JSON.stringify({ ...state, updated_at: new Date().toISOString() }),
    ) as InterviewSessionState;
    await this.store.register(this.keyForSession(sessionKey), stamped);
    this.cache.set(sessionKey, structuredClone(stamped));
    return stamped;
  }

  async clearSession(sessionKey: string, interviewId?: string): Promise<void> {
    await this.queue.enqueue(sessionKey, async () => {
      if (interviewId && (await this.getState(sessionKey))?.interview_id !== interviewId) return;
      await this.removeSession(sessionKey);
    });
  }

  private async removeSession(sessionKey: string): Promise<void> {
    await this.store.delete(this.keyForSession(sessionKey));
    this.cache.delete(sessionKey);
  }

  private async startSession(
    sessionKey: string,
    params: InterviewAdvanceInput,
  ): Promise<InterviewSessionState> {
    const existingTargets = params.existingTargets ?? [];
    const now = new Date().toISOString();
    const needsConfirm = existingTargets.length > 0;
    return this.saveState(sessionKey, {
      interview_id: randomUUID(),
      active: true,
      mode: params.mode ?? "init",
      workspace_key: params.workspaceKey,
      requested_city: params.requestedCity,
      city_pool: params.cityPool,
      step: needsConfirm ? 0 : 1,
      overwrite_confirmed: !needsConfirm,
      existing_targets: [...existingTargets],
      interview_language: params.language ?? "zh",
      support_reception_mode: {},
      user_facts: {},
      started_at: now,
      updated_at: now,
    });
  }

  async readyInterview(
    sessionKey: string,
    workspaceKey: string,
    mode?: InterviewSessionState["mode"],
  ) {
    const state = await this.getState(sessionKey);
    if (
      !state?.active ||
      !state.interview_id ||
      !state.overwrite_confirmed ||
      state.step !== 8 ||
      (mode && state.mode !== mode) ||
      state.workspace_key !== workspaceKey ||
      !state.human_mbti ||
      !state.persona_mbti ||
      !state.persona_gender ||
      !state.persona_name ||
      !state.persona_age ||
      !state.preview_confirmed ||
      !state.sample
    ) {
      return undefined;
    }
    return state;
  }

  // A hot replacement may leave an older hook alive. CAS prevents its callback
  // from restoring an interview that another plugin instance finished or replaced.
  private async updateApproval(
    sessionKey: string,
    update: (state: InterviewSessionState) => InterviewSessionState["approval"],
  ) {
    return this.queue.enqueue(sessionKey, async () => {
      const key = this.keyForSession(sessionKey);
      const { value, comparison } = await this.store.observe(key);
      if (!value?.active) return;
      const approval = update(value);
      if (!approval) return;
      const next = JSON.parse(
        JSON.stringify({ ...value, approval, updated_at: new Date().toISOString() }),
      ) as InterviewSessionState;
      const result = await this.store.compareAndApply(key, comparison, {
        operation: "update",
        action: "set",
        value: next,
      });
      if (result.status !== "applied") return;
      this.cache.set(sessionKey, next);
      return approval.id;
    });
  }

  beginApproval(sessionKey: string, interviewId: string, timeoutMs: number) {
    return this.updateApproval(sessionKey, ({ interview_id, approval }) => {
      if (interview_id !== interviewId) return;
      if (approval?.status === "pending" && approval.expires_at > Date.now()) return;
      return { id: randomUUID(), status: "pending", expires_at: Date.now() + timeoutMs };
    });
  }

  async resolveApproval(
    sessionKey: string,
    id: string,
    decision: "allow-once" | "deny" | "timeout" | "cancelled",
  ) {
    await this.updateApproval(sessionKey, ({ approval }) => {
      if (approval?.id !== id || approval.status !== "pending") return;
      return { ...approval, status: decision };
    });
  }

  async commit(
    sessionKey: string,
    workspaceKey: string,
    mode: InterviewSessionState["mode"],
    write: (state: InterviewSessionState) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    return this.queue.enqueue(sessionKey, async () => {
      const state = await this.readyInterview(sessionKey, workspaceKey, mode);
      if (!state) {
        return {
          ok: false,
          code: "interview_not_ready",
          reason: "Complete the matching interview through Step 8 first.",
        };
      }
      const result = await write(state);
      if (result.ok === true) {
        try {
          await this.removeSession(sessionKey);
        } catch {
          // The authoritative write succeeded. Keep its lifecycle event visible to the host.
          return {
            ...result,
            interview_cleanup_warning: "Interview cleanup failed. Cancel the completed interview.",
          };
        }
      }
      return result;
    });
  }

  // Only an explicit slash command can bind an old, unscoped interview to this workspace.
  async resumeLegacy(
    sessionKey: string,
    workspaceKey: string,
    workspaceDir: string,
    confirmed: boolean,
  ) {
    return this.queue.enqueue(sessionKey, async () => {
      const old = await this.getState(sessionKey);
      if (!old?.active || old.workspace_key || old.interview_id) {
        return { ok: false, code: "legacy_interview_required" };
      }
      const { mode, existingTargets } = resolveInterviewStart(workspaceDir, old.mode);
      if (existingTargets.length && !confirmed) {
        return {
          ok: false,
          code: "overwrite_confirmation_required",
          existingTargets,
          message:
            "确认沿用旧采访回答并重写 SOUL.md、persona/PERSONA_PROFILE.md，且定点更新 IDENTITY.md、USER.md、MEMORY.md 托管区域，请本人发送 /persona resume --confirm-overwrite。",
        };
      }
      const state = await this.saveState(sessionKey, {
        ...old,
        mode,
        interview_id: randomUUID(),
        workspace_key: workspaceKey,
        existing_targets: existingTargets,
        sample: undefined,
        requested_city: undefined,
        city_pool: undefined,
        approval: undefined,
        preview_confirmed: false,
        overwrite_confirmed: true,
        step: old.step === 0 ? 1 : old.step,
      });
      return { ok: true, mode, step: state.step };
    });
  }

  async advance(sessionKey: string, input: InterviewAdvanceInput) {
    return this.queue.enqueue(sessionKey, () => this.advanceStep(sessionKey, input));
  }

  private async lockSample(
    sessionKey: string,
    state: InterviewSessionState,
    input: InterviewAdvanceInput,
  ) {
    const key = this.keyForSession(sessionKey);
    const { value, comparison } = await this.store.observe(key);
    if (
      !value ||
      value.interview_id !== state.interview_id ||
      value.updated_at !== state.updated_at ||
      value.sample
    ) {
      throw new Error("Interview changed. Read status before drafting.");
    }
    const sample = input.sampleForDraft ? await input.sampleForDraft(state) : drawSample(state);
    const next = JSON.parse(
      JSON.stringify({ ...state, sample, updated_at: new Date().toISOString() }),
    ) as InterviewSessionState;
    const result = await this.store.compareAndApply(key, comparison, {
      operation: "update",
      action: "set",
      value: next,
    });
    if (result.status !== "applied") throw new Error("Interview changed. Read status before drafting.");
    this.cache.set(sessionKey, structuredClone(next));
    return next;
  }

  private async advanceStep(
    sessionKey: string,
    input: InterviewAdvanceInput,
  ): Promise<{ ok: boolean; state?: InterviewSessionState; message: string }> {
    const current = await this.getState(sessionKey);
    if (
      current?.active &&
      !current.workspace_key &&
      !current.interview_id &&
      input.workspaceKey &&
      !input.restart
    ) {
      return { ok: false, message: LEGACY_INTERVIEW_MESSAGE };
    }

    if (input.action === "start") {
      if (
        current?.active &&
        input.workspaceKey &&
        current.workspace_key !== input.workspaceKey &&
        !input.restart
      ) {
        return { ok: false, message: "Workspace changed. Use /persona init to restart." };
      }
      const state = await this.startSession(sessionKey, input);
      return { ok: true, state, message: formatInterviewStartMessage(state) };
    }

    if (current && input.workspaceKey && current.workspace_key !== input.workspaceKey) {
      return { ok: false, message: "Workspace changed. Start a new interview." };
    }

    if (input.action === "status") {
      if (!current?.active) {
        return { ok: true, message: "No active persona interview in this session." };
      }
      const next =
        current.step === 8 && current.preview_confirmed && !current.sample
          ? await this.lockSample(sessionKey, current, input)
          : current;
      return {
        ok: true,
        state: next,
        message: next.preview_confirmed
          ? "Preview confirmed and sample locked. Proceed with drafting."
          : `Interview active at Step ${next.step} (${next.mode}).`,
      };
    }

    if (input.action === "cancel") {
      await this.removeSession(sessionKey);
      return { ok: true, message: "Persona interview cancelled and cleared." };
    }

    if (!current || !current.active) {
      return { ok: false, message: "No active persona interview session. Call start first." };
    }

    const outcome = applyStepAction(
      current,
      input as InterviewAdvanceInput & { action: Exclude<InterviewAdvanceInput["action"], "start" | "status" | "cancel"> },
      this.pluginRootDir,
    );
    if (outcome.kind === "error") {
      return { ok: false, state: outcome.state, message: outcome.message };
    }
    if (outcome.kind === "cancel") {
      await this.removeSession(sessionKey);
      return { ok: true, message: outcome.message };
    }
    if (outcome.kind === "confirm_preview") {
      const next = current.sample
        ? await this.saveState(sessionKey, outcome.state)
        : await this.lockSample(sessionKey, outcome.state, input);
      return { ok: true, state: next, message: outcome.message };
    }
    const next = await this.saveState(sessionKey, outcome.state);
    return { ok: true, state: next, message: outcome.message };
  }

  draftingBrief(state: InterviewSessionState) {
    return draftingBrief(state, this.pluginRootDir);
  }

  async readReference(
    sessionKey: string,
    workspaceKey: string,
    reference: unknown,
    page: unknown,
  ) {
    const state =
      reference === "initialization_flow"
        ? await this.getState(sessionKey)
        : await this.readyInterview(sessionKey, workspaceKey);
    if (!state?.active || state.workspace_key !== workspaceKey) {
      return { ok: false, code: "interview_not_ready" };
    }
    return readInterviewReference(this.pluginRootDir, reference, page, state);
  }

  buildActiveInterviewInjection(state: InterviewSessionState, workspaceDir?: string): string {
    return buildActiveInterviewInjection(state, this.pluginRootDir, workspaceDir);
  }
}
