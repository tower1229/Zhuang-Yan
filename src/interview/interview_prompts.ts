import { buildInteractionGuidance } from "../contracts/interaction_guidance";
import {
  nextMissingSupportField,
  parseSupportReceptionBlock,
  SUPPORT_MODE_ORDER,
  SUPPORT_MODE_VALUES,
  type SupportReceptionMode,
} from "../contracts/support_reception";
import { extractUserNotes, extractUserScalarFields } from "../profile/user_file";
import { readWorkspaceUser } from "../profile/workspace_files";
import type {
  InterviewSessionState,
  StoredPersonaRecordV2,
} from "../types/persona_contract";
import { detectExplicitInitIntent, type ExplicitInitIntent } from "./init_intent";
import { buildDraftingDirectives, draftingBrief } from "./drafting";

export {
  detectExplicitInitIntent,
  nextMissingSupportField,
  SUPPORT_MODE_ORDER,
  SUPPORT_MODE_VALUES,
  type ExplicitInitIntent,
};

export interface UserMdGapInspection {
  exists: boolean;
  unavailable?: boolean;
  present: string[];
  missing: string[];
  timezone?: string;
}

export function inspectUserMdGaps(workspaceDir: string): UserMdGapInspection {
  const user = readWorkspaceUser(workspaceDir);
  if (user.status !== "ok") {
    return {
      exists: user.status !== "missing",
      unavailable: user.status !== "missing",
      present: [],
      missing: ["What to call them", "Pronouns", "Timezone", "Support reception mode"],
    };
  }
  const raw = user.text;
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
  checkField("What to call them", /^- (?:\*\*)?What to call them:(?:\*\*)?[ \t]*(.*)$/m);
  checkField("Pronouns", /^- (?:\*\*)?Pronouns:(?:\*\*)?[ \t]*(.*)$/m);
  const timezone = checkField("Timezone", /^- (?:\*\*)?Timezone:(?:\*\*)?[ \t]*(.*)$/m);
  if (parseSupportReceptionBlock(raw).diagnostic === "ok") {
    present.push("Support reception mode");
  } else {
    missing.push("Support reception mode");
  }
  return { exists: true, present, missing, timezone };
}

type SupportPromptEntry = { question: string; options: readonly [string, string, string] };
const SUPPORT_FIELD_PROMPTS: Record<keyof SupportReceptionMode, { zh: SupportPromptEntry; en: SupportPromptEntry }> = {
  expressiveness: {
    zh: { question: "1/5 表达关心的明显程度（expressiveness）：", options: [
      "low — 克制含蓄，从细节体现，不直白夸奖",
      "medium — 自然温和，点到为止",
      "high — 直接明说欣赏与在意",
    ] },
    en: { question: "1/5 Care expressiveness (expressiveness):", options: [
      "low — understated, shown through small concrete details",
      "medium — natural, measured warmth",
      "high — direct, open appreciation",
    ] },
  },
  pacing: {
    zh: { question: "2/5 聊事情时的推进节奏（pacing）：", options: [
      "slow — 先听完，不急着给计划或任务",
      "medium — 顺着你的节奏，每次只推进一点",
      "fast — 回应后直接给一个可立即开始的动作",
    ] },
    en: { question: "2/5 Conversation pacing (pacing):", options: [
      "slow — listen first, wait before proposing steps",
      "medium — follow your pace, one point at a time",
      "fast — offer one immediately actionable next step",
    ] },
  },
  closeness_preference: {
    zh: { question: "3/5 你犹豫或退后时的距离感（closeness_preference）：", options: [
      "reserved — 留出空间，不追问也不强行邀请",
      "respectful — 由你决定距离，敏感话题先征求同意",
      "proactive — 温和轻推一次，拒绝或沉默就停",
    ] },
    en: { question: "3/5 Distance when you hesitate (closeness_preference):", options: [
      "reserved — give space, no follow-up questions",
      "respectful — let you set the distance, ask before going deeper",
      "proactive — one gentle invitation, stop at silence or refusal",
    ] },
  },
  emotional_intensity_tolerance: {
    zh: { question: "4/5 对方回应时的情绪浓度（emotional_intensity_tolerance）：", options: [
      "low — 平静素淡，不要夸张渲染",
      "medium — 贴合你的语气，有分寸的温暖",
      "high — 你情绪强烈时可以鲜明呼应，但不替你放大",
    ] },
    en: { question: "4/5 Emotional intensity (emotional_intensity_tolerance):", options: [
      "low — calm and plain, no dramatic phrasing",
      "medium — measured warmth matching your tone",
      "high — vivid mirroring when you express strong feelings",
    ] },
  },
  first_need_when_distressed: {
    zh: { question: "5/5 遇到烦心事时最先需要什么（first_need_when_distressed）：", options: [
      "emotion_first — 先接住情绪，再谈分析与办法",
      "clarity_first — 第一句先理清事实，情绪安抚放后面",
      "mixed — 简短同时兼顾事实与感受，再继续",
    ] },
    en: { question: "5/5 First need when distressed (first_need_when_distressed):", options: [
      "emotion_first — acknowledge the feeling first, analyze later",
      "clarity_first — separate facts first, reassurance later",
      "mixed — briefly pair facts and feeling before moving on",
    ] },
  },
};

export function formatInterviewStartMessage(state: InterviewSessionState): string {
  const en = state.interview_language === "en";
  if (state.step === 0) {
    const targets = state.existing_targets.join(", ");
    if (en) {
      return [
        `Existing persona files detected (${targets}).`,
        "Proceeding will rewrite SOUL.md and persona/PERSONA_PROFILE.md, and targetedly patch:",
        "- IDENTITY.md (managed fields only; Avatar / Appearance preserved)",
        "- USER.md (managed fields & preferences; existing Notes preserved)",
        "- MEMORY.md (managed block only; external long-term memory preserved)",
        "",
        "A. Continue  /  B. Cancel",
      ].join("\n");
    }
    return [
      `检测到已有档案文件（${targets}）。`,
      "继续将重写 SOUL.md 和 persona/PERSONA_PROFILE.md，并仅定点更新：",
      "- IDENTITY.md 受管字段（保留 Avatar / Appearance 等第三方字段）",
      "- USER.md 受管字段与偏好（保留已有 Notes）",
      "- MEMORY.md 受管块（保留标记外的长期记忆）",
      "",
      "A. 继续  /  B. 取消",
    ].join("\n");
  }
  return en
    ? "Let's start your persona interview. First, what is your MBTI type? (e.g., INTJ, ENFP)"
    : "开始人物初始化采访。第一步：你的 MBTI 是什么？（直接回复 4 位类型代码即可，例如 INTJ、ENFP）";
}

function savedPreferenceEntries(
  saved: InterviewSessionState["saved_preferences"],
): Array<[keyof SupportReceptionMode, string]> {
  if (!saved) return [];
  const entries: Array<[keyof SupportReceptionMode, string]> = [];
  for (const field of SUPPORT_MODE_ORDER) {
    const val = saved[field];
    if (typeof val === "string" && val.trim()) {
      entries.push([field, val]);
    }
  }
  return entries;
}

const DIRECT_TOOL_CALL_RULE =
  "Call persona_interview_advance directly without narrating or pre-announcing the tool call to the user.";

export function buildActiveInterviewInjection(
  state: InterviewSessionState,
  pluginRootDir: string,
  workspaceDir?: string,
): string {
  const en = state.interview_language === "en";
  const lang = en ? "English" : "Chinese (中文)";
  const header = [
    `[PERSONA_INTERVIEW_V2 mode=${state.mode} step=${state.step} language=${lang}]`,
    "During the interview, answer questions about what you are doing with the current interview step only. " +
      "Do not narrate a life scene, claim a location or outfit, or take a photo. If asked for one, offer to resume after completing or cancelling the interview. " +
      "An unrelated question never counts as a choice or consent.",
  ].join("\n");

  if (state.step === 0) {
    const targets = state.existing_targets.join(", ");
    return [
      header,
      "Step 0 (Overwrite Disclosure): Disclose accurately before asking any persona questions:",
      `- Existing targets: ${targets}`,
      "- Rewrites: SOUL.md, persona/PERSONA_PROFILE.md.",
      "- Targeted patches: IDENTITY.md (managed fields only; preserves Avatar/Appearance), USER.md (managed fields & preferences; preserves existing Notes), MEMORY.md (managed block only; preserves external long-term memory).",
      en
        ? "Ask the user to confirm: A. Continue / B. Cancel."
        : "请用户确认：A. 继续 / B. 取消。",
      'When the user responds, call persona_interview_advance({ action: "confirm_overwrite", confirmed: true | false }).',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  if (state.step === 1) {
    return [
      header,
      "Step 1 (Human MBTI): Ask directly for the user's 4-letter MBTI code (e.g. INTJ, ENFP). Do NOT render a 16-option menu.",
      'When the user provides a valid 4-letter MBTI code, call persona_interview_advance({ action: "set_human_mbti", human_mbti: "<CODE>" }).',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  if (state.step === 2) {
    return [
      header,
      `Step 2 (Persona Gender): User MBTI is ${state.human_mbti}. Ask for the persona's gender with 2 concise options (${en ? "Male / Female" : "男 / 女"}).`,
      'When the user responds, call persona_interview_advance({ action: "set_gender", gender: "Male" | "Female" }).',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  if (state.step === 3 || state.step === 4) {
    const rec = state.lookup_result;
    const rejected = state.rejected_names?.length
      ? `Exclude these already-rejected/previous names: ${state.rejected_names.join(", ")}.`
      : "No rejected names yet.";
    const recLine = rec
      ? `Deterministic match: ${state.human_mbti} -> ${state.persona_mbti}. Reason: ${rec.reason}`
      : `Current partner MBTI (user override): ${state.persona_mbti}.`;
    return [
      header,
      `Step 3/4 (Partner MBTI & Name): Gender is ${state.persona_gender}. ${recLine}`,
      `Present the partner MBTI recommendation and immediately suggest 3 strictly gender-accurate (${state.persona_gender}), ${state.persona_mbti}-aligned English names, each with a brief cultural/aura hint.`,
      rejected,
      en
        ? "Add one concise line noting they can pick one, ask for another batch, enter a custom name (English or Chinese), or reply with another MBTI code to override the partner type."
        : "用一句话补充说明：可以直接选一个、换一批、输入自定义中英文名，或直接回复其他 MBTI 代码改选类型。",
      "Tool calls:",
      '- Picked/custom name: persona_interview_advance({ action: "set_name", persona_name: "<name>", rejected_names: [...] })',
      '- Refresh batch: persona_interview_advance({ action: "set_name", rejected_names: ["<shown1>", "<shown2>", "<shown3>"] }) (omit persona_name)',
      '- Override partner MBTI: persona_interview_advance({ action: "set_partner_mbti", partner_mbti: "<CODE>" })',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  if (state.step === 5) {
    return [
      header,
      `Step 5 (Persona Age): Persona so far is ${state.persona_name} (${state.persona_gender}, ${state.persona_mbti}).`,
      "Ask directly for an integer age (16-99). Do NOT render an age-range menu.",
      'When the user replies with an age, call persona_interview_advance({ action: "set_age", persona_age: <integer> }).',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  if (state.step === 6) {
    if (state.return_to_preview) {
      const currentSummary = SUPPORT_MODE_ORDER.map(
        (field) => `${field}=${state.support_reception_mode[field] ?? "(unset)"}`,
      ).join(", ");
      return [
        header,
        `Step 6 (Support Reception Mode — Edit from Preview): Current 5-dimension values: ${currentSummary}.`,
        en
          ? "Show the current 5-dimension values and ask which dimension the user wants to edit."
          : "展示当前 5 维偏好取值，询问用户想修改哪一项。",
        '- Save edit and return directly to Step 8: persona_interview_advance({ action: "set_support_mode", support_field: "<field>", support_value: "<value>" })',
        '- Keep unchanged and return directly to Step 8: persona_interview_advance({ action: "set_support_mode", skip_remaining: true })',
        "Do NOT advance to Step 7 when returning from preview.",
        DIRECT_TOOL_CALL_RULE,
      ].join("\n");
    }

    const hasAnsweredAny = Object.keys(state.support_reception_mode).length > 0;
    const savedEntries = savedPreferenceEntries(state.saved_preferences);
    if (!hasAnsweredAny && savedEntries.length === SUPPORT_MODE_ORDER.length) {
      const summary = savedEntries.map(([field, val]) => `${field}=${val}`).join(", ");
      return [
        header,
        `Step 6 (Support Reception Mode — Rebuild Reuse): Saved 5-dimension preferences found: ${summary}.`,
        en
          ? "Show a concise summary of these 5 saved preferences and offer: A. Reuse saved 5 preferences / B. Edit one / C. Re-select one by one."
          : "简明展示已有 5 维偏好，并让用户选择：A. 沿用已有 5 维偏好 / B. 修改某项 / C. 重新逐项选择。",
        '- On A (reuse all 5): call persona_interview_advance({ action: "set_support_mode", reuse_saved: true }).',
        '- On B (edit one based on saved 5): ask which dimension and new value, then call persona_interview_advance({ action: "set_support_mode", reuse_saved: true, support_field: "<field>", support_value: "<value>" }).',
        '- On C (re-select one by one): ask ONE dimension at a time and call persona_interview_advance({ action: "set_support_mode", support_field: "<field>", support_value: "<value>" }).',
        DIRECT_TOOL_CALL_RULE,
      ].join("\n");
    }
    if (!hasAnsweredAny && savedEntries.length > 0) {
      const summary = savedEntries.map(([field, val]) => `${field}=${val}`).join(", ");
      const remaining = SUPPORT_MODE_ORDER.length - savedEntries.length;
      return [
        header,
        `Step 6 (Support Reception Mode — Partial Rebuild Reuse): Found ${savedEntries.length}/5 saved preferences (${summary}); ${remaining} dimension(s) missing.`,
        en
          ? `Show the ${savedEntries.length} saved preference(s) concisely and offer: A. Keep saved ${savedEntries.length} and fill only the remaining ${remaining} / B. Re-select all 5 one by one.`
          : `简明展示已有的 ${savedEntries.length} 项偏好，并让用户选择：A. 沿用已有 ${savedEntries.length} 项并仅补选剩余 ${remaining} 项 / B. 重新逐项选择全部 5 项。`,
        '- On A (keep saved & fill remaining): call persona_interview_advance({ action: "set_support_mode", reuse_saved: true }).',
        '- On B (re-select all 5): ask 1/5 (expressiveness) and call persona_interview_advance({ action: "set_support_mode", support_field: "expressiveness", support_value: "low" | "medium" | "high" }).',
        '- If the user explicitly asks to skip preferences: call persona_interview_advance({ action: "set_support_mode", skip_remaining: true }).',
        DIRECT_TOOL_CALL_RULE,
      ].join("\n");
    }

    const nextField = nextMissingSupportField(state.support_reception_mode);
    if (!nextField) {
      return [
        header,
        'All 5 support preferences are recorded. Call persona_interview_advance({ action: "set_support_mode", skip_remaining: true }) to advance to Step 7.',
        DIRECT_TOOL_CALL_RULE,
      ].join("\n");
    }
    const promptSpec = SUPPORT_FIELD_PROMPTS[nextField][state.interview_language];
    return [
      header,
      `Step 6 (Support Reception Mode): Ask ONLY this single dimension now (<= 3 concise options per turn):`,
      promptSpec.question,
      ...promptSpec.options.map((opt) => `- ${opt}`),
      `When the user answers, call persona_interview_advance({ action: "set_support_mode", support_field: "${nextField}", support_value: "${SUPPORT_MODE_VALUES[nextField].join('" | "')}" }). If the user explicitly asks to skip remaining preferences, pass skip_remaining: true.`,
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  if (state.step === 7) {
    const canReadExistingUser = Boolean(
      workspaceDir && state.overwrite_confirmed && state.existing_targets.includes("USER.md"),
    );
    const existingRead = canReadExistingUser && workspaceDir ? readWorkspaceUser(workspaceDir) : undefined;
    const useSessionFacts = Boolean(state.user_facts.existing_seeded || state.return_to_preview);
    const scalars = useSessionFacts
      ? {
          name: state.user_facts.name,
          call_them: state.user_facts.call_them,
          pronouns: state.user_facts.pronouns,
          timezone: state.user_facts.timezone,
        }
      : existingRead?.status === "ok"
        ? extractUserScalarFields(existingRead.text)
        : {};
    const existingNotes =
      state.user_facts.existing_notes ??
      (existingRead?.status === "ok" ? extractUserNotes(existingRead.text) : undefined);

    const preservedParts: string[] = [];
    if (scalars.name) preservedParts.push(`Name=${scalars.name}`);
    if (scalars.call_them) preservedParts.push(`What to call them=${scalars.call_them}`);
    if (scalars.pronouns) preservedParts.push(`Pronouns=${scalars.pronouns}`);
    if (scalars.timezone) preservedParts.push(`Timezone=${scalars.timezone}`);

    return [
      header,
      "Step 7 (User Facts & Notes):",
      preservedParts.length > 0
        ? `Existing USER.md fields detected: ${preservedParts.join("; ")}. Show this preserved summary to the user (these existing fields are kept automatically unless overridden or explicitly cleared with "").`
        : "No existing USER.md scalar fields detected.",
      existingNotes
        ? "Existing USER.md Notes detected and will be automatically preserved on commit; mention this reassuringly."
        : "No existing USER.md Notes detected.",
      "Collect any missing `call_them` and `pronouns` (you MUST explicitly ask about pronouns if missing; if the user prefers to leave pronouns blank, record pronouns_asked: true). Also ask ONE optional open question about durable habits, restrictions, sensitivities, or boundaries they want remembered (explicitly skippable -> notes_asked: true).",
      'When the user responds, call persona_interview_advance({ action: "set_user_facts", user_facts: { reuse_existing?: true, name?, call_them?, pronouns?, pronouns_asked?, timezone?, notes?, notes_asked? } }).',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  // Step 8
  if (!state.preview_confirmed) {
    const guidance = buildInteractionGuidance(state.support_reception_mode);
    const facts = state.user_facts;
    return [
      header,
      "Step 8 (Natural Partner-Perspective Preview — NOT YET CONFIRMED):",
      `Persona summary: ${state.persona_name} · ${state.persona_gender} · ${state.persona_age} · ${state.persona_mbti} (matched to user ${state.human_mbti}).`,
      `User info to save: name=${facts.name || "(blank)"}, call_them=${facts.call_them || "(blank)"}, pronouns=${facts.pronouns || "(blank)"}, timezone=${facts.timezone || "(auto/blank)"}${facts.notes ? ", plus new Notes" : ""}${facts.existing_notes ? " (existing Notes preserved)" : ""}.`,
      "Partner-perspective behavioral summary of the 5 interaction preferences (rewrite naturally in the partner's behavioral perspective; NEVER paste raw user-perspective option labels under 'how they respond'):",
      ...(guidance.length > 0
        ? guidance.map((line) => `- ${line}`)
        : ["- Default balanced, respectful pacing and warmth."]),
      en
        ? "Present this preview concisely and ask the user to confirm, cancel, or tell you what to adjust (gender / MBTI & name / age / preferences / user info)."
        : "简明呈现以上预览，请用户确认开始生成、取消，或指出想调整的项（性别 / MBTI 与名字 / 年龄 / 交互偏好 / 个人信息）。",
      "Tool calls:",
      '- Confirm: persona_interview_advance({ action: "confirm_preview", confirmed: true })',
      '- Cancel: persona_interview_advance({ action: "confirm_preview", confirmed: false })',
      '- Edit a step: persona_interview_advance({ action: "confirm_preview", jump_to_step: 2 | 3 | 5 | 6 | 7 })',
      DIRECT_TOOL_CALL_RULE,
    ].join("\n");
  }

  const brief = draftingBrief(state, pluginRootDir);
  return [header, buildDraftingDirectives(state, brief)].join("\n");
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
