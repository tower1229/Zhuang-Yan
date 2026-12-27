import { draftingBrief } from "./drafting";
import { interviewMenu, renderMenu } from "./choices";
import { parseSupportReceptionBlock } from "../contracts/support_reception";
import { readWorkspaceUser } from "../profile/workspace_files";
import type {
  InterviewSessionState,
  StoredPersonaRecordV2,
} from "../types/persona_contract";

export { nextMissingSupportField, SUPPORT_MODE_ORDER, SUPPORT_MODE_VALUES } from "../contracts/support_reception";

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

export function buildActiveInterviewInjection(
  state: InterviewSessionState,
  pluginRootDir: string,
  _workspaceDir?: string,
): string {
  const lang = state.interview_language === "en" ? "English" : "Chinese (中文)";
  const header = `[PERSONA_INTERVIEW_V2 mode=${state.mode} step=${state.step} language=${lang}]`;

  const menu = interviewMenu(state);
  if (menu) return [
    header,
    "One menu per turn. Pass only the user's literal current option to persona_interview_advance with action choose, question " + menu.question + " and choice. Never infer a choice, combine questions or fill in missing answers. Return the next menu verbatim and wait.",
    renderMenu(state),
  ].join("\n");

  const brief = draftingBrief(state, pluginRootDir);
  if (brief.wait) return [header, brief.wait].join("\n");
  const target = state.mode === "rebuild" ? "persona_rebuild_managed_profile" : "persona_commit_initialization";
  const status = state.approval?.status;
  return [
    header,
    status && ["deny", "timeout", "cancelled"].includes(status)
      ? "Last approval was " + status + " and is closed. Wait for an explicit user retry before submitting again."
      : "The user confirmed this preview. Complete it now.",
    "Call " + target + " directly with ONE argument named portrait. No status query, catalog search, exec, markdown drafting or extra preflight. The plugin fills the five files and validates them before requesting one-time approval.",
    "Write original single-line prose in " + lang + ". Use the selected character and sampled details below. Include BOTH literal origin and tension in the origin paragraph. No private user details, support scripts or invented shared history. Use concrete everyday clothes with colors.",
    "Only report completion after a successful tool result. On denied approval, stop. After success greet them naturally in one or two sentences, without listing files or settings.",
    JSON.stringify({ sample: brief.sample, character: brief.character, identity_selection: brief.identity_selection }),
  ].join("\n");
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
