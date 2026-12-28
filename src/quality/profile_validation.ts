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

const BARE_AGE_RE = /^\d{1,3}\s*(?:岁|years?\s*old|yo)?$/iu;
const MIN_CONSTRAINT_RULE_CHARS = 6;

function checkDraftFields(contract: PersonaContractV1, errors: string[]) {
  if (!contract.identity.home_city) errors.push("PERSONA_PROFILE.md Meta missing home_city");
  if (!contract.identity.home_country) errors.push("PERSONA_PROFILE.md Meta missing home_country");
  if (!contract.identity.home_timezone) errors.push("PERSONA_PROFILE.md Meta missing home_timezone");
  if (!contract.identity.living_style) errors.push("PERSONA_PROFILE.md Identity missing living_style");
  if (!contract.identity.base_environment) {
    errors.push("PERSONA_PROFILE.md Identity missing base_environment");
  }
  errors.push(...requiredListErrors(contract));
  if (!contract.rich?.persona_id) errors.push("PERSONA_PROFILE.md Meta missing persona_id");
  if (!contract.rich?.display_name) errors.push("PERSONA_PROFILE.md Identity missing display_name");
  if (!contract.rich?.age) errors.push("PERSONA_PROFILE.md Identity missing age");
  if (!contract.rich?.gender) errors.push("PERSONA_PROFILE.md Identity missing gender");
  if (!contract.rich?.mbti) errors.push("PERSONA_PROFILE.md Identity missing mbti");
  const lifeStage = contract.rich?.life_stage?.trim() ?? "";
  if (!lifeStage) {
    errors.push("PERSONA_PROFILE.md Identity missing life_stage");
  } else if (BARE_AGE_RE.test(lifeStage)) {
    errors.push(`PERSONA_PROFILE.md Identity life_stage must describe a real life stage rather than repeating the age ("${lifeStage}")`);
  }
  if (!contract.soul.temperament) errors.push("PERSONA_PROFILE.md Soul missing temperament");
  if (!contract.soul.emotional_style) errors.push("PERSONA_PROFILE.md Soul missing emotional_style");
  if (!contract.soul.social_style) errors.push("PERSONA_PROFILE.md Soul missing social_style");
  if (!contract.soul.cognitive_style) errors.push("PERSONA_PROFILE.md Soul missing cognitive_style");
  if (!contract.memory.long_term_habits.length) {
    errors.push("PERSONA_PROFILE.md Stable Memory missing long_term_habits");
  }
  if (!contract.memory.long_term_preferences.length) {
    errors.push("PERSONA_PROFILE.md Stable Memory missing long_term_preferences");
  }
  if (!contract.rhythm.weekday_bias.length) {
    errors.push("PERSONA_PROFILE.md Daily Rhythm Tendencies missing weekday_bias");
  }
  if (!contract.rhythm.weekend_bias.length) {
    errors.push("PERSONA_PROFILE.md Daily Rhythm Tendencies missing weekend_bias");
  }
  const timeOfDayCount = [
    contract.rhythm.morning_bias,
    contract.rhythm.afternoon_bias,
    contract.rhythm.evening_bias,
    contract.rhythm.late_night_bias,
  ].filter((list) => list.length > 0).length;
  if (timeOfDayCount < 3) {
    errors.push(
      "PERSONA_PROFILE.md Daily Rhythm Tendencies must populate at least 3 of morning_bias, afternoon_bias, evening_bias, late_night_bias",
    );
  }
  for (const key of ["must", "should", "avoid"] as const) {
    const tooShort = contract.constraints[key].filter((item) => item.trim().length < MIN_CONSTRAINT_RULE_CHARS);
    if (tooShort.length > 0) {
      errors.push(
        `PERSONA_PROFILE.md Constraint Rules "${key}" entries must be substantive rules (>= ${MIN_CONSTRAINT_RULE_CHARS} chars), not bare keywords: ${tooShort.join(", ")}`,
      );
    }
  }
  if (
    !contract.appearance.default_home_style ||
    !contract.appearance.default_outing_style ||
    !contract.appearance.default_exercise_style
  ) {
    errors.push(
      "PERSONA_PROFILE.md Appearance Tendencies missing default_home_style, default_outing_style, or default_exercise_style",
    );
  }

  const proseEntries: Array<[string, string]> = [
    ["living_style", contract.identity.living_style ?? ""],
    ["occupation_style", contract.identity.occupation_style ?? ""],
    ["base_environment", contract.identity.base_environment ?? ""],
    ["temperament", contract.soul.temperament ?? ""],
    ["emotional_style", contract.soul.emotional_style ?? ""],
    ["social_style", contract.soul.social_style ?? ""],
    ["cognitive_style", contract.soul.cognitive_style ?? ""],
    ["aesthetic_bias", contract.soul.aesthetic_bias ?? ""],
    ["default_home_style", contract.appearance.default_home_style ?? ""],
    ["default_outing_style", contract.appearance.default_outing_style ?? ""],
    ["default_exercise_style", contract.appearance.default_exercise_style ?? ""],
    ["appearance_priority", contract.appearance.appearance_priority ?? ""],
    ...contract.memory.long_term_habits.map((v): [string, string] => ["long_term_habits", v]),
    ...contract.memory.long_term_preferences.map((v): [string, string] => ["long_term_preferences", v]),
    ...contract.memory.durable_commitments.map((v): [string, string] => ["durable_commitments", v]),
    ...contract.memory.recurring_patterns.map((v): [string, string] => ["recurring_patterns", v]),
    ...contract.constraints.must.map((v): [string, string] => ["constraints.must", v]),
    ...contract.constraints.should.map((v): [string, string] => ["constraints.should", v]),
    ...contract.constraints.avoid.map((v): [string, string] => ["constraints.avoid", v]),
  ];
  const seenByText = new Map<string, string>();
  const reportedPairs = new Set<string>();
  for (const [fieldName, rawText] of proseEntries) {
    const normalized = rawText.trim().replace(/\s+/g, " ").toLowerCase();
    if (normalized.length < 16) continue;
    const prevField = seenByText.get(normalized);
    if (!prevField) {
      seenByText.set(normalized, fieldName);
    } else if (prevField !== fieldName) {
      const pairKey = [prevField, fieldName].sort().join("|") + "|" + normalized;
      if (!reportedPairs.has(pairKey)) {
        reportedPairs.add(pairKey);
        errors.push(
          `PERSONA_PROFILE.md duplicates identical prose across fields (${prevField} and ${fieldName}); write distinct details for each field`,
        );
      }
    }
  }
}

// Legacy adoption deliberately accepts older profiles without all rich draft fields.
export function validateProfile(profileText: string, mode: "draft" | "legacy", locked?: HomeLocation) {
  const errors: string[] = [];
  const parsed = parsePersonaProfileMarkdown(profileText);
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
