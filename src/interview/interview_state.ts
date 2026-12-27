import { randomUUID } from "node:crypto";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import { drawSample } from "../sampling/persona_sample";
import { listExistingWorkspaceTargets } from "../profile/workspace_files";
import type { KeyedStoreV2Like } from "../storage/keyed_store_adapter";
import type {
  InterviewSessionState,
  InterviewStep,
  SupportReceptionMode,
} from "../types/persona_contract";
import {
  buildActiveInterviewInjection,
  buildEvolutionDeltaPromptNote,
  detectExplicitInitIntent,
  inspectUserMdGaps,
} from "./interview_prompts";
import {
  isSupportValue,
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
  SUPPORT_MODE_VALUES,
} from "../contracts/support_reception";
import { draftingBrief, readInterviewReference } from "./drafting";
import { isValidMbtiCode, lookupMbtiRecommendation, resolvePluginRootDir } from "./mbti_lookup";

export {
  buildEvolutionDeltaPromptNote,
  detectExplicitInitIntent,
  inspectUserMdGaps,
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
};

export function resolveInterviewStart(workspaceDir: string, requested: InterviewSessionState["mode"] = "init") {
  const existingTargets = listExistingWorkspaceTargets(workspaceDir);
  const mode: InterviewSessionState["mode"] = existingTargets.length > 0 ? "rebuild" : requested;
  return { mode, existingTargets };
}

export const LEGACY_INTERVIEW_MESSAGE =
  "An older interview has no workspace binding. Ask the user to run /persona resume to keep answers or /persona init to restart. Never replay consent.";

export const INTERVIEW_ACTIONS = [
  "start",
  "confirm_overwrite",
  "set_human_mbti",
  "set_gender",
  "set_name",
  "set_age",
  "set_support_mode_field",
  "set_user_facts",
  "cancel",
  "status",
] as const;

export interface InterviewAdvanceInput {
  action: (typeof INTERVIEW_ACTIONS)[number];
  mode?: "init" | "rebuild";
  language?: "zh" | "en";
  existingTargets?: string[];
  restart?: boolean;
  requestedCity?: InterviewSessionState["requested_city"];
  cityPool?: string;
  sampleForDraft?: (state: InterviewSessionState) => Promise<NonNullable<InterviewSessionState["sample"]>>;
  workspaceKey?: string;
  confirmed?: boolean;
  human_mbti?: string;
  gender?: "Male" | "Female";
  persona_name?: string;
  persona_age?: number;
  support_field?: keyof SupportReceptionMode;
  support_value?: string;
  user_facts?: InterviewSessionState["user_facts"];
}

const REQUIRED_STEP: Record<Exclude<InterviewAdvanceInput["action"], "start" | "cancel" | "status">, InterviewStep> = {
  confirm_overwrite: 0,
  set_human_mbti: 1,
  set_gender: 2,
  set_name: 4,
  set_age: 5,
  set_support_mode_field: 6,
  set_user_facts: 7,
};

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

  private async startSession(sessionKey: string, params: InterviewAdvanceInput): Promise<InterviewSessionState> {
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

  async readyInterview(sessionKey: string, workspaceKey: string, mode?: InterviewSessionState["mode"]) {
    const state = await this.getState(sessionKey);
    if (!state?.active || !state.interview_id || !state.overwrite_confirmed || state.step !== 8 ||
        (mode && state.mode !== mode) || state.workspace_key !== workspaceKey ||
        !state.human_mbti || !state.persona_mbti || !state.persona_gender ||
        !state.persona_name || !state.persona_age || nextMissingSupportField(state.support_reception_mode) ||
        !(state.user_facts.pronouns?.trim() || state.user_facts.pronouns_asked === true)) return undefined;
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
      const next = { ...value, approval, updated_at: new Date().toISOString() };
      const result = await this.store.compareAndApply(key, comparison, {
        operation: "update", action: "set", value: next,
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

  async resolveApproval(sessionKey: string, id: string, decision: "allow-once" | "deny" | "timeout" | "cancelled") {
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
        return { ok: false, code: "interview_not_ready", reason: "Complete the matching interview through Step 8 first." };
      }
      const result = await write(state);
      if (result.ok === true) {
        try {
          await this.removeSession(sessionKey);
        } catch {
          // The authoritative write succeeded. Keep its lifecycle event visible to the host.
          return { ...result, interview_cleanup_warning: "Interview cleanup failed. Cancel the completed interview." };
        }
      }
      return result;
    });
  }

  // Only an explicit slash command can bind an old, unscoped interview to this workspace.
  async resumeLegacy(sessionKey: string, workspaceKey: string, workspaceDir: string, confirmed: boolean) {
    return this.queue.enqueue(sessionKey, async () => {
      const old = await this.getState(sessionKey);
      if (!old?.active || old.workspace_key || old.interview_id) {
        return { ok: false, code: "legacy_interview_required" };
      }
      const { mode, existingTargets } = resolveInterviewStart(workspaceDir, old.mode);
      if (existingTargets.length && !confirmed) {
        return { ok: false, code: "overwrite_confirmation_required", existingTargets,
          message: "确认沿用旧采访回答并重写 SOUL.md、MEMORY.md、USER.md、persona/PERSONA_PROFILE.md，且仅更新 IDENTITY.md 托管字段，请本人发送 /persona resume --confirm-overwrite。" };
      }
      const state = await this.saveState(sessionKey, {
        ...old, mode, interview_id: randomUUID(), workspace_key: workspaceKey, existing_targets: existingTargets,
        sample: undefined, requested_city: undefined, city_pool: undefined, approval: undefined, overwrite_confirmed: true, step: old.step === 0 ? 1 : old.step,
      });
      return { ok: true, mode, step: state.step };
    });
  }

  async advance(sessionKey: string, input: InterviewAdvanceInput) {
    return this.queue.enqueue(sessionKey, () => this.advanceStep(sessionKey, input));
  }

  private async lockSample(sessionKey: string, state: InterviewSessionState, input: InterviewAdvanceInput) {
    const key = this.keyForSession(sessionKey);
    const { value, comparison } = await this.store.observe(key);
    if (!value || value.interview_id !== state.interview_id || value.updated_at !== state.updated_at || value.sample) {
      throw new Error("Interview changed. Read status before drafting.");
    }
    const sample = input.sampleForDraft ? await input.sampleForDraft(state) : drawSample(state);
    const next = { ...state, sample, updated_at: new Date().toISOString() };
    const result = await this.store.compareAndApply(key, comparison, {
      operation: "update", action: "set", value: next,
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
    if (current?.active && !current.workspace_key && !current.interview_id && input.workspaceKey &&
        !input.restart) {
      return { ok: false, message: LEGACY_INTERVIEW_MESSAGE };
    }
    if (input.action === "start") {
      const state = await this.startSession(sessionKey, input);
      return {
        ok: true,
        state,
        message:
          state.step === 0
            ? "Before Step 1 explain that SOUL.md, MEMORY.md, USER.md and persona/PERSONA_PROFILE.md will be rewritten, IDENTITY.md only patched in managed fields. Wait for fresh explicit confirmation."
            : "Interview started at Step 1 (human MBTI).",
      };
    }

    if (current && input.workspaceKey && current.workspace_key !== input.workspaceKey) {
      return { ok: false, message: "Workspace changed. Start a new interview." };
    }
    if (input.action === "status") {
      return {
        ok: true,
        state: current?.active && current.step === 8 && !current.sample
          ? await this.lockSample(sessionKey, current, input) : current,
        message: current?.active
          ? `Active interview at Step ${current.step}.`
          : "No active persona interview in this session.",
      };
    }

    if (input.action === "cancel") {
      await this.removeSession(sessionKey);
      return { ok: true, message: "Persona interview cancelled and cleared." };
    }

    if (!current || !current.active) {
      return { ok: false, message: "No active persona interview session. Call start first." };
    }

    const requiredStep = REQUIRED_STEP[input.action];
    if (requiredStep !== current.step) {
      return { ok: false, state: current, message: `Cannot run ${input.action} at Step ${current.step}.` };
    }

    if (input.action === "confirm_overwrite") {
      if (typeof input.confirmed !== "boolean") return { ok: false, message: "Explicit confirmation required." };
      if (!input.confirmed) {
        await this.removeSession(sessionKey);
        return { ok: true, message: "Overwrite declined; initialization stopped without modifying files." };
      }
      const next = await this.saveState(sessionKey, {
        ...current,
        overwrite_confirmed: true,
        step: 1,
      });
      return { ok: true, state: next, message: "Overwrite confirmed; proceed to Step 1 (human MBTI)." };
    }

    if (!current.overwrite_confirmed) {
      return { ok: false, state: current, message: "Cannot advance before overwrite confirmation is granted." };
    }

    if (input.action === "set_human_mbti") {
      if (!input.human_mbti || !isValidMbtiCode(input.human_mbti)) {
        return { ok: false, state: current, message: "Provide a valid four-letter MBTI code." };
      }
      const lookup = lookupMbtiRecommendation(input.human_mbti, this.pluginRootDir);
      const next = await this.saveState(sessionKey, {
        ...current,
        human_mbti: lookup.human_mbti,
        persona_mbti: lookup.recommended,
        lookup_result: lookup,
        step: 2,
      });
      return {
        ok: true,
        state: next,
        message: `Locked human_mbti=${lookup.human_mbti}, recommended persona_mbti=${lookup.recommended}. Proceed to Step 2 (persona gender).`,
      };
    }

    if (input.action === "set_gender") {
      if (input.gender !== "Male" && input.gender !== "Female") {
        return { ok: false, state: current, message: 'gender must be "Male" or "Female".' };
      }
      const next = await this.saveState(sessionKey, { ...current, persona_gender: input.gender, step: 4 });
      return {
        ok: true,
        state: next,
        message: `Locked persona_gender=${input.gender}; Step 3 recommendation ready (${current.persona_mbti ?? "pending"}). Proceed to Step 4 (3 English name candidates).`,
      };
    }

    if (input.action === "set_name") {
      if (!input.persona_name?.trim()) return { ok: false, state: current, message: "persona_name is required." };
      const next = await this.saveState(sessionKey, { ...current, persona_name: input.persona_name.trim(), step: 5 });
      return {
        ok: true,
        state: next,
        message: `Locked persona_name=${next.persona_name}. Proceed to Step 5 (ask ONLY for age in a standalone turn).`,
      };
    }

    if (input.action === "set_age") {
      if (
        typeof input.persona_age !== "number" ||
        !Number.isInteger(input.persona_age) ||
        input.persona_age < 16 ||
        input.persona_age > 99
      ) {
        return { ok: false, state: current, message: "persona_age must be an integer between 16 and 99." };
      }
      const next = await this.saveState(sessionKey, { ...current, persona_age: input.persona_age, step: 6 });
      return {
        ok: true,
        state: next,
        message: `Locked persona_age=${input.persona_age}. Proceed to Step 6 (collect support_reception_mode one field per turn).`,
      };
    }

    if (input.action === "set_support_mode_field") {
      const field = input.support_field;
      const value = input.support_value?.trim().toLowerCase();
      if (!field || field !== nextMissingSupportField(current.support_reception_mode)) {
        return { ok: false, state: current, message: `Invalid support_field: ${String(field)}` };
      }
      if (!isSupportValue(field, value)) {
        return {
          ok: false,
          state: current,
          message: `Invalid value "${String(value)}" for ${field}; allowed: ${SUPPORT_MODE_VALUES[field].join(" | ")}`,
        };
      }
      const nextMode: Partial<SupportReceptionMode> = { ...current.support_reception_mode, [field]: value };
      const missing = nextMissingSupportField(nextMode);
      const nextStep: InterviewStep = missing ? 6 : 7;
      const next = await this.saveState(sessionKey, { ...current, support_reception_mode: nextMode, step: nextStep });
      return {
        ok: true,
        state: next,
        message: missing
          ? `Recorded ${field}=${value}. Next Step 6 field: ${missing}.`
          : "All 5 support_reception_mode fields locked. Proceed to Step 7 (USER.md gap-check).",
      };
    }

    if (input.action === "set_user_facts") {
      const mergedFacts = { ...current.user_facts, ...(input.user_facts ?? {}) };
      const missingSupport = nextMissingSupportField(current.support_reception_mode);
      const readyForDraft = !missingSupport && Boolean(mergedFacts.pronouns?.trim() || mergedFacts.pronouns_asked === true);
      const answered = { ...current, user_facts: mergedFacts };
      const next = readyForDraft
        ? await this.lockSample(sessionKey, { ...answered, step: 8 }, input)
        : await this.saveState(sessionKey, answered);
      return {
        ok: true,
        state: next,
        message: readyForDraft
          ? "Step 8 ready. Follow the drafting instructions and preflight before submitting."
          : "User facts updated; ensure Pronouns has been asked before proceeding to Step 8.",
      };
    }

    return { ok: false, state: current, message: `Unsupported action: ${String(input.action)}` };
  }

  draftingBrief(state: InterviewSessionState) {
    return draftingBrief(state, this.pluginRootDir);
  }

  async readReference(sessionKey: string, workspaceKey: string, reference: unknown, page: unknown) {
    const state = reference === "initialization_flow"
      ? await this.getState(sessionKey)
      : await this.readyInterview(sessionKey, workspaceKey);
    if (!state?.active || state.workspace_key !== workspaceKey) return { ok: false, code: "interview_not_ready" };
    return readInterviewReference(this.pluginRootDir, reference, page, state);
  }

  buildActiveInterviewInjection(state: InterviewSessionState, workspaceDir?: string): string {
    return buildActiveInterviewInjection(state, this.pluginRootDir, workspaceDir);
  }
}
