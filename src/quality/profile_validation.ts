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
  if (!contract.rich?.life_stage) errors.push("PERSONA_PROFILE.md Identity missing life_stage");
  if (!contract.soul.temperament) errors.push("PERSONA_PROFILE.md Soul missing temperament");
  if (!contract.soul.emotional_style) errors.push("PERSONA_PROFILE.md Soul missing emotional_style");
  if (!contract.soul.social_style) errors.push("PERSONA_PROFILE.md Soul missing social_style");
  if (!contract.soul.cognitive_style) errors.push("PERSONA_PROFILE.md Soul missing cognitive_style");
  if (
    !contract.appearance.default_home_style ||
    !contract.appearance.default_outing_style ||
    !contract.appearance.default_exercise_style
  ) {
    errors.push(
      "PERSONA_PROFILE.md Appearance Tendencies missing default_home_style, default_outing_style, or default_exercise_style",
    );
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
