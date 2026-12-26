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
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
  SUPPORT_MODE_VALUES,
} from "./interview_prompts";
import { lookupMbtiRecommendation, resolvePluginRootDir } from "./mbti_lookup";

export {
  buildEvolutionDeltaPromptNote,
  detectExplicitInitIntent,
  inspectUserMdGaps,
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
};

export interface InterviewAdvanceInput {
  action:
    | "start"
    | "confirm_overwrite"
    | "set_human_mbti"
    | "set_gender"
    | "set_name"
    | "set_age"
    | "set_support_mode_field"
    | "set_user_facts"
    | "cancel"
    | "status";
  mode?: "init" | "rebuild";
  language?: "zh" | "en";
  existingTargets?: string[];
  confirmed?: boolean;
  human_mbti?: string;
  gender?: "Male" | "Female";
  persona_name?: string;
  persona_age?: number;
  support_field?: keyof SupportReceptionMode;
  support_value?: string;
  user_facts?: InterviewSessionState["user_facts"];
}

export class InterviewStateManager {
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

  getCachedProjection(sessionKey: string): Record<string, unknown> | undefined {
    const state = this.cache.get(sessionKey);
    if (!state || !state.active) return undefined;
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
    const cached = this.cache.get(sessionKey);
    if (cached) return structuredClone(cached);
    const loaded = await this.store.lookup(this.keyForSession(sessionKey));
    if (loaded) {
      this.cache.set(sessionKey, loaded);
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
    this.cache.set(sessionKey, structuredClone(stamped));
    await this.store.register(this.keyForSession(sessionKey), stamped);
    return stamped;
  }

  async clearSession(sessionKey: string): Promise<void> {
    this.cache.delete(sessionKey);
    await this.store.delete(this.keyForSession(sessionKey));
  }

  async startSession(params: {
    sessionKey: string;
    mode: "init" | "rebuild";
    language?: "zh" | "en";
    existingTargets: string[];
  }): Promise<InterviewSessionState> {
    const now = new Date().toISOString();
    const needsConfirm = params.existingTargets.length > 0;
    return this.saveState(params.sessionKey, {
      active: true,
      mode: params.mode,
      step: needsConfirm ? 0 : 1,
      overwrite_confirmed: !needsConfirm,
      existing_targets: [...params.existingTargets],
      interview_language: params.language ?? "zh",
      support_reception_mode: {},
      user_facts: {},
      started_at: now,
      updated_at: now,
    });
  }

  async advance(
    sessionKey: string,
    input: InterviewAdvanceInput,
  ): Promise<{ ok: boolean; state?: InterviewSessionState; message: string }> {
    if (input.action === "start") {
      const state = await this.startSession({
        sessionKey,
        mode: input.mode ?? "init",
        language: input.language ?? "zh",
        existingTargets: input.existingTargets ?? [],
      });
      return {
        ok: true,
        state,
        message:
          state.step === 0
            ? "Existing persona targets detected; awaiting explicit overwrite confirmation before Step 1."
            : "Interview started at Step 1 (human MBTI).",
      };
    }

    if (input.action === "status") {
      const state = await this.getState(sessionKey);
      return {
        ok: true,
        state,
        message: state?.active
          ? `Active interview at Step ${state.step}.`
          : "No active persona interview in this session.",
      };
    }

    if (input.action === "cancel") {
      await this.clearSession(sessionKey);
      return { ok: true, message: "Persona interview cancelled and cleared." };
    }

    const current = await this.getState(sessionKey);
    if (!current || !current.active) {
      return { ok: false, message: "No active persona interview session. Call start first." };
    }

    if (input.action === "confirm_overwrite") {
      if (!input.confirmed) {
        await this.clearSession(sessionKey);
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
      if (!input.human_mbti) return { ok: false, state: current, message: "human_mbti is required." };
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
      if (!field || !SUPPORT_MODE_VALUES[field]) {
        return { ok: false, state: current, message: `Invalid support_field: ${String(field)}` };
      }
      if (!value || !SUPPORT_MODE_VALUES[field].includes(value)) {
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
      const readyForDraft = !missingSupport && Boolean(mergedFacts.pronouns || mergedFacts.pronouns_asked);
      const next = await this.saveState(sessionKey, {
        ...current,
        user_facts: mergedFacts,
        step: readyForDraft ? 8 : 7,
      });
      return {
        ok: true,
        state: next,
        message: readyForDraft
          ? "Step 7 user facts complete. Proceed to Step 8 (draft 5 files and call persona_commit_initialization or persona_rebuild_managed_profile)."
          : "User facts updated; ensure Pronouns has been asked before proceeding to Step 8.",
      };
    }

    return { ok: false, state: current, message: `Unsupported action: ${String(input.action)}` };
  }

  buildActiveInterviewInjection(state: InterviewSessionState, workspaceDir?: string): string {
    return buildActiveInterviewInjection(state, this.pluginRootDir, workspaceDir);
  }
}
