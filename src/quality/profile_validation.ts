import { requiredListErrors } from "../contracts/contract_rules";
import { parseClosenessPreference, SUPPORT_MODE_VALUES } from "../contracts/support_reception";
import { PERSONA_CONTRACT_SCHEMA_VERSION, RHYTHM_ACTIVITY_KEYS } from "../plugin_metadata";
import {
  buildPersonaContractFromProfile,
  parsePersonaProfileMarkdown,
  REQUIRED_PROFILE_SECTIONS,
} from "../profile/profile_markdown";
import { bindHome, invalidHome } from "../contracts/home";
import type { HomeLocation, PersonaContractV1 } from "../types/persona_contract";

function checkDraftFields(contract: PersonaContractV1, errors: string[]) {
  const { identity: i, rich: r, soul, appearance, memory, rhythm } = contract;
  const required = [i.home_city, i.home_country, i.home_timezone, i.living_style, i.base_environment,
    r?.persona_id, r?.display_name, r?.gender, r?.mbti, r?.life_stage, r?.primary_language,
    soul.temperament, soul.emotional_style, soul.social_style, soul.cognitive_style,
    appearance.default_home_style, appearance.default_outing_style, appearance.default_exercise_style];
  if (required.some((item) => !item)) errors.push("Missing required persona scalar");
  const age = Number(r?.age);
  if (!Number.isInteger(age) || age < 16 || age > 99) errors.push("Invalid persona age");
  errors.push(...requiredListErrors(contract));
  if (!memory.long_term_habits.length || !memory.long_term_preferences.length) errors.push("Missing stable habits");
  if (!rhythm.weekday_bias.length || !rhythm.weekend_bias.length || !rhythm.evening_bias.length ||
      !rhythm.late_night_bias.length || !(rhythm.morning_bias.length || rhythm.afternoon_bias.length)) {
    errors.push("Missing required rhythm fields");
  }
}

// Legacy adoption deliberately accepts older profiles without all rich draft fields.
export function validateProfile(profileText: string, mode: "draft" | "legacy", locked?: HomeLocation) {
  const errors: string[] = [];
  const parsed = parsePersonaProfileMarkdown(profileText);
  if (parsed.parse_warnings.some((s) => s.startsWith("Duplicate"))) errors.push("Duplicate profile keys or sections");
  const version = parsed.sections.meta?.schema_version;
  if (version !== undefined && version !== PERSONA_CONTRACT_SCHEMA_VERSION) errors.push("Unsupported profile version");
  const contract = buildPersonaContractFromProfile(parsed);
  const home = contract.identity;
  const draft = mode === "draft";
  if (home.home_city && !bindHome(home, locked)) errors.push(invalidHome);
  if (draft && home.base_environment_city_id && home.base_environment_city_id !== home.home_city_id) {
    errors.push("Identity base_environment_city_id conflicts with home_city");
  }
  if (draft && profileText.trimStart().split(/\r?\n/, 1)[0].trim() !== "# PERSONA_PROFILE") {
    errors.push('persona/PERSONA_PROFILE.md must start with "# PERSONA_PROFILE"');
  }
  for (const section of REQUIRED_PROFILE_SECTIONS) {
    if (!parsed.sections[section]) {
      errors.push(draft
        ? `persona/PERSONA_PROFILE.md is missing required section: ${section}`
        : `Missing required section: ${section}`);
    }
  }
  if (parsed.has_legacy_constraint_headings) {
    const prefix = draft ? "persona/PERSONA_PROFILE.md " : "";
    errors.push(prefix + 'Constraint Rules must use "- must:" / "- should:" / "- avoid:" instead of "### must" subheadings');
  }
  // Contract conversion already validates and normalizes the rhythm block.
  const rhythm = parsed.raw_world_rhythm_constraints ?? parsed.sections.daily_rhythm_tendencies?.world_rhythm_constraints;
  if (rhythm !== undefined && !contract.world_rhythm_constraints) {
    errors.push(draft
      ? `persona/PERSONA_PROFILE.md has invalid world_rhythm_constraints (allowed keys: ${RHYTHM_ACTIVITY_KEYS.join(", ")}; valid HH:MM ranges with start !== end)`
      : "Invalid world_rhythm_constraints block");
  }

  if (draft) {
    if (parsed.sections.meta?.schema_version !== PERSONA_CONTRACT_SCHEMA_VERSION) {
      errors.push("PERSONA_PROFILE.md Meta requires schema_version: " + PERSONA_CONTRACT_SCHEMA_VERSION);
    }
    const raw = parsed.sections.soul?.closeness_preference;
    if (typeof raw === "string" && raw.trim() && !parseClosenessPreference(raw)) {
      errors.push(
        `PERSONA_PROFILE.md Soul has invalid closeness_preference "${raw.trim()}" (allowed: ${SUPPORT_MODE_VALUES.closeness_preference.join(" | ")})`,
      );
    }
    checkDraftFields(contract, errors);
  } else {
    if (!contract.identity.home_city) errors.push("Meta missing home_city");
    if (!contract.identity.home_timezone) errors.push("Meta missing home_timezone");
    if (!contract.identity.base_environment) errors.push("Identity missing base_environment");
    if (!contract.rich?.display_name) errors.push("Identity missing display_name");
  }
  return { contract, errors, parseWarnings: parsed.parse_warnings };
}
