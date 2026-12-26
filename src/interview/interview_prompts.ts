import { readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import type {
  InterviewSessionState,
  StoredPersonaRecordV2,
  SupportReceptionMode,
} from "../types/persona_contract";
import { readMbtiReferenceMarkdown, readSoulTemplateMarkdown } from "./mbti_lookup";

export const SUPPORT_MODE_ORDER: readonly (keyof SupportReceptionMode)[] = [
  "expressiveness",
  "pacing",
  "closeness_preference",
  "emotional_intensity_tolerance",
  "first_need_when_distressed",
];

export const SUPPORT_MODE_VALUES: Record<keyof SupportReceptionMode, readonly string[]> = {
  expressiveness: ["low", "medium", "high"],
  pacing: ["slow", "medium", "fast"],
  closeness_preference: ["reserved", "respectful", "proactive"],
  emotional_intensity_tolerance: ["low", "medium", "high"],
  first_need_when_distressed: ["emotion_first", "clarity_first", "mixed"],
};

export function nextMissingSupportField(
  mode: Partial<SupportReceptionMode>,
): keyof SupportReceptionMode | null {
  for (const field of SUPPORT_MODE_ORDER) {
    if (!mode[field]) return field;
  }
  return null;
}

export function detectExplicitInitIntent(
  userMessage: string,
): { mode: "init" | "rebuild"; language: "zh" | "en" } | null {
  const text = userMessage.trim();
  if (!text) return null;
  if (/^(?:rebuild persona|regenerate persona settings)/i.test(text)) {
    return { mode: "rebuild", language: "en" };
  }
  if (/^(?:重建人格|重新生成人格|重置人格)/.test(text)) {
    return { mode: "rebuild", language: "zh" };
  }
  if (/^(?:initialize persona|run persona initialization)/i.test(text)) {
    return { mode: "init", language: "en" };
  }
  if (/^(?:调用\s*persona\s*进行初始化|初始化人格|\/persona\s+init)/i.test(text)) {
    return { mode: "init", language: /--en\b/i.test(text) ? "en" : "zh" };
  }
  return null;
}

export interface UserMdGapInspection {
  exists: boolean;
  present: string[];
  missing: string[];
  timezone?: string;
}

export function inspectUserMdGaps(workspaceDir: string): UserMdGapInspection {
  const raw = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "USER.md"));
  if (!raw) {
    return {
      exists: false,
      present: [],
      missing: ["What to call them", "Pronouns", "Timezone", "Support reception mode"],
    };
  }
  const present: string[] = [];
  const missing: string[] = [];
  const checkField = (label: string, regex: RegExp): string | undefined => {
    const match = raw.match(regex);
    const val = match?.[1]?.trim();
    if (val) {
      present.push(label);
      return val;
    }
    missing.push(label);
    return undefined;
  };
  checkField("What to call them", /^- What to call them:[ \t]*(.+)$/m);
  checkField("Pronouns", /^- Pronouns:[ \t]*(.+)$/m);
  const timezone = checkField("Timezone", /^- Timezone:[ \t]*(.+)$/m);
  if (/^- Support reception mode:/m.test(raw)) {
    present.push("Support reception mode");
  } else {
    missing.push("Support reception mode");
  }
  return { exists: true, present, missing, timezone };
}

export function buildActiveInterviewInjection(
  state: InterviewSessionState,
  pluginRootDir: string,
  workspaceDir?: string,
): string {
  const lang = state.interview_language === "en" ? "English" : "Chinese (中文)";
  const header = `[PERSONA_INTERVIEW_V2 mode=${state.mode} step=${state.step} language=${lang}]`;

  if (state.step === 0) {
    return [
      header,
      `Existing targets detected: ${state.existing_targets.join(", ")}.`,
      "Disclose that SOUL.md, MEMORY.md, USER.md, and persona/PERSONA_PROFILE.md will be rewritten while IDENTITY.md will only patch managed fields (preserving Avatar:), then wait for explicit user confirmation.",
      'Once the user responds, call persona_interview_advance({ action: "confirm_overwrite", confirmed: true|false }).',
    ].join("\n");
  }

  if (state.step === 1) {
    return [
      header,
      "Ask ONLY Step 1: the human user's MBTI type (e.g., INTJ, ENFP). One question only, matching the locked interview language.",
      'After the user answers, call persona_interview_advance({ action: "set_human_mbti", human_mbti }).',
    ].join("\n");
  }

  if (state.step === 2 || state.step === 3) {
    return [
      header,
      `Locked human_mbti=${state.human_mbti}; deterministic recommended persona_mbti=${state.persona_mbti}.`,
      "Ask ONLY Step 2: the persona's gender (A. Male / B. Female in the locked language).",
      'After the user answers, call persona_interview_advance({ action: "set_gender", gender: "Male"|"Female" }).',
    ].join("\n");
  }

  if (state.step === 4) {
    return [
      header,
      `Present Step 3 confirmation (human_mbti=${state.human_mbti} -> persona_mbti=${state.persona_mbti}; reason: ${state.lookup_result?.reason ?? ""}) without asking whether to accept, then immediately offer 3 English name candidates matching gender=${state.persona_gender}.`,
      'When the user chooses a name, call persona_interview_advance({ action: "set_name", persona_name }).',
    ].join("\n");
  }

  if (state.step === 5) {
    return [
      header,
      `Locked name=${state.persona_name}. Ask ONLY Step 5: the persona's age. Do NOT ask city, job, hobbies, or Step 6/7 questions in this turn.`,
      'After the user answers, call persona_interview_advance({ action: "set_age", persona_age }).',
    ].join("\n");
  }

  if (state.step === 6) {
    const nextField = nextMissingSupportField(state.support_reception_mode) ?? "expressiveness";
    const options = SUPPORT_MODE_VALUES[nextField].join(" / ");
    return [
      header,
      `Step 6 (one question per turn): ask ONLY about support_reception_mode.${nextField} (normalized values: ${options}) in ${lang}. Do NOT bundle multiple fields or Step 7.`,
      `After the user answers, call persona_interview_advance({ action: "set_support_mode_field", support_field: "${nextField}", support_value }).`,
    ].join("\n");
  }

  if (state.step === 7) {
    const gap = workspaceDir ? inspectUserMdGaps(workspaceDir) : undefined;
    const gapSummary = gap
      ? gap.exists
        ? `Existing USER.md gap-check: present=[${gap.present.join(", ")}], missing=[${gap.missing.join(", ")}]${gap.timezone ? ` (existing Timezone=${gap.timezone})` : ""}.`
        : "No existing USER.md found; collect What to call them, Pronouns (must explicitly ask), and optional durable notes/boundaries."
      : "Check existing USER.md for What to call them, Pronouns, Timezone, and Support reception mode.";
    return [
      header,
      "Step 7 (USER.md gap-check): ask only for missing user-side facts (What to call them, Pronouns if not yet asked, and optional durable notes/boundaries; do not push for Timezone unless offered).",
      gapSummary,
      'Then call persona_interview_advance({ action: "set_user_facts", user_facts: { ... , pronouns_asked: true } }).',
    ].join("\n");
  }

  const humanRef = state.human_mbti
    ? readMbtiReferenceMarkdown(state.human_mbti, pluginRootDir)
    : undefined;
  const personaRef = state.persona_mbti
    ? readMbtiReferenceMarkdown(state.persona_mbti, pluginRootDir)
    : undefined;
  const soulTemplate = readSoulTemplateMarkdown(pluginRootDir);
  const commitTool =
    state.mode === "rebuild"
      ? "persona_rebuild_managed_profile"
      : "persona_commit_initialization";

  return [
    header,
    `Draft all 5 files from scratch (do NOT copy old prose) and submit via ${commitTool}.`,
    `Locked facts: human_mbti=${state.human_mbti}, persona_mbti=${state.persona_mbti}, gender=${state.persona_gender}, name=${state.persona_name}, age=${state.persona_age}, support_reception_mode=${JSON.stringify(state.support_reception_mode)}, user_facts=${JSON.stringify(state.user_facts)}.`,
    `Lookup package: ${JSON.stringify(state.lookup_result ?? {})}`,
    "Quality gate rules: PERSONA_PROFILE.md must have all 8 canonical H2 sections + rich fields + `- must:`/`- should:`/`- avoid:` lists; SOUL.md must follow SOUL.template.md with an Origin Paragraph and no generic AI filler; MEMORY.md must have 4 sections and no relationship labels; USER.md must record all 5 support_reception_mode fields.",
    "After commit succeeds, inspect lifecycle_event (protocol: persona_lifecycle_v2): if avatar_missing is true, guide triggering stella-selfie with lifecycle_event.avatar_prompt_seed to generate the initial portrait and update only IDENTITY.md's Avatar: line.",
    soulTemplate ? `\n--- SOUL.template.md ---\n${soulTemplate}` : "",
    humanRef ? `\n--- Human MBTI (${state.human_mbti}) ---\n${humanRef}` : "",
    personaRef ? `\n--- Persona MBTI (${state.persona_mbti}) ---\n${personaRef}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildEvolutionDeltaPromptNote(
  record: StoredPersonaRecordV2 | undefined,
): string | undefined {
  if (!record?.managed) return undefined;
  if (Object.values(record.last_evolutions).filter(Boolean).length === 0) return undefined;

  const lines: string[] = [
    `[PERSONA_STABLE_UPDATES revision=${record.revision}]`,
    "Authoritative post-initialization persona evolutions (treat these as current stable facts alongside SOUL.md):",
  ];
  if (record.last_evolutions.relocation) {
    const city = record.contract.identity.home_city;
    const tz = record.contract.identity.home_timezone;
    lines.push(`- Current home city: ${city ?? "updated"}${tz ? ` (${tz})` : ""}`);
  }
  if (record.last_evolutions.career_change && record.contract.identity.occupation_style) {
    lines.push(`- Current occupation style: ${record.contract.identity.occupation_style}`);
  }
  if (record.last_evolutions.durable_rhythm_change && record.contract.world_rhythm_constraints) {
    lines.push(
      `- Current durable rhythm windows: ${JSON.stringify(record.contract.world_rhythm_constraints)}`,
    );
  }
  if (record.last_evolutions.appearance_style_shift) {
    const parts = [
      record.contract.appearance.default_home_style
        ? `home=${record.contract.appearance.default_home_style}`
        : "",
      record.contract.appearance.default_outing_style
        ? `outing=${record.contract.appearance.default_outing_style}`
        : "",
      record.contract.appearance.default_exercise_style
        ? `exercise=${record.contract.appearance.default_exercise_style}`
        : "",
      record.contract.soul.aesthetic_bias ?? record.contract.rich?.aesthetic_bias
        ? `aesthetic=${record.contract.soul.aesthetic_bias ?? record.contract.rich?.aesthetic_bias}`
        : "",
    ].filter(Boolean);
    if (parts.length > 0) {
      lines.push(`- Current appearance style: ${parts.join("; ")}`);
    }
  }
  if (record.last_evolutions.living_environment_change) {
    const env = record.contract.identity.base_environment;
    const zones = record.contract.identity.common_zones;
    lines.push(
      `- Current living environment: ${env ?? "updated"}${zones.length > 0 ? ` (zones: ${zones.join(", ")})` : ""}`,
    );
  }
  if (record.last_evolutions.durable_habit_change) {
    const habits = record.contract.memory.long_term_habits;
    if (habits.length > 0) {
      lines.push(`- Current long-term habits: ${habits.join("; ")}`);
    }
  }
  return lines.join("\n");
}
