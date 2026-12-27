import { parseClosenessPreference } from "../contracts/support_reception";
import { PERSONA_CONTRACT_SCHEMA_VERSION } from "../plugin_metadata";
import type { PersonaContractV1 } from "../types/persona_contract";

function pushScalar(lines: string[], key: string, value: string | undefined): void {
  if (value && value.trim()) {
    lines.push(`- ${key}: ${value.trim()}`);
  }
}

function pushList(lines: string[], key: string, values: string[], alwaysMultiLine = false): void {
  const cleaned = values.map((v) => v.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  // Bracketed text would be parsed as an inline array, not a literal item.
  if (!alwaysMultiLine && cleaned.length === 1 && !/^\[.*\]$/.test(cleaned[0])) {
    lines.push(`- ${key}: ${cleaned[0]}`);
    return;
  }
  lines.push(`- ${key}:`);
  for (const item of cleaned) {
    lines.push(`  - ${item}`);
  }
}

/** Render the canonical and rich fields shared with Her's profile reader. */
export function renderPersonaProfileMarkdown(
  contract: PersonaContractV1,
  meta?: { revision?: number; updated_at?: string },
): string {
  const lines: string[] = ["# PERSONA_PROFILE", "", "## Meta"];
  pushScalar(lines, "schema_version", contract.schema_version || PERSONA_CONTRACT_SCHEMA_VERSION);
  pushScalar(lines, "home_city", contract.identity.home_city);
  pushScalar(lines, "home_city_id", contract.identity.home_city_id);
  pushScalar(lines, "home_area", contract.identity.home_area);
  pushScalar(lines, "home_country", contract.identity.home_country);
  pushScalar(lines, "home_timezone", contract.identity.home_timezone);
  pushScalar(lines, "persona_id", contract.rich?.persona_id);
  pushScalar(lines, "primary_language", contract.rich?.primary_language);
  if (typeof meta?.revision === "number" && meta.revision > 0) {
    lines.push(`- revision: ${meta.revision}`);
  }
  if (meta?.updated_at) {
    lines.push(`- updated_at: ${meta.updated_at}`);
  }

  lines.push("", "## Identity");
  pushScalar(lines, "living_style", contract.identity.living_style);
  pushScalar(lines, "base_environment", contract.identity.base_environment);
  pushScalar(lines, "base_environment_city_id", contract.identity.base_environment_city_id);
  pushList(lines, "common_zones", contract.identity.common_zones);
  pushList(lines, "routine_context", contract.identity.routine_context);
  pushScalar(lines, "display_name", contract.rich?.display_name);
  pushScalar(lines, "age", contract.rich?.age);
  pushScalar(lines, "gender", contract.rich?.gender);
  pushScalar(lines, "mbti", contract.rich?.mbti);
  pushScalar(lines, "life_stage", contract.rich?.life_stage);
  pushScalar(lines, "mobility_radius", contract.rich?.mobility_radius);
  pushScalar(lines, "occupation_style", contract.identity.occupation_style);

  lines.push("", "## Soul");
  pushScalar(lines, "temperament", contract.soul.temperament);
  pushScalar(lines, "emotional_style", contract.soul.emotional_style);
  pushScalar(lines, "social_style", contract.soul.social_style);
  pushScalar(lines, "cognitive_style", contract.soul.cognitive_style);
  pushList(lines, "values", contract.soul.values);
  pushScalar(lines, "aesthetic_bias", contract.soul.aesthetic_bias ?? contract.rich?.aesthetic_bias);
  pushScalar(lines, "closeness_preference", parseClosenessPreference(contract.soul.closeness_preference));

  lines.push("", "## Stable Memory");
  pushList(lines, "long_term_habits", contract.memory.long_term_habits);
  pushList(lines, "long_term_preferences", contract.memory.long_term_preferences);
  pushList(lines, "durable_commitments", contract.memory.durable_commitments);
  pushList(lines, "recurring_patterns", contract.memory.recurring_patterns);
  pushList(lines, "important_non_temporal_facts", contract.memory.important_non_temporal_facts);

  lines.push("", "## Daily Rhythm Tendencies");
  pushList(lines, "weekday_bias", contract.rhythm.weekday_bias);
  pushList(lines, "weekend_bias", contract.rhythm.weekend_bias);
  pushList(lines, "morning_bias", contract.rhythm.morning_bias);
  pushList(lines, "afternoon_bias", contract.rhythm.afternoon_bias);
  pushList(lines, "evening_bias", contract.rhythm.evening_bias);
  pushList(lines, "late_night_bias", contract.rhythm.late_night_bias);
  if (
    contract.world_rhythm_constraints &&
    Object.keys(contract.world_rhythm_constraints).length > 0
  ) {
    lines.push(`- world_rhythm_constraints: ${JSON.stringify(contract.world_rhythm_constraints)}`);
  }

  lines.push("", "## Appearance Tendencies");
  pushScalar(lines, "default_home_style", contract.appearance.default_home_style);
  pushScalar(lines, "default_outing_style", contract.appearance.default_outing_style);
  pushScalar(lines, "default_exercise_style", contract.appearance.default_exercise_style);
  pushList(lines, "change_triggers", contract.appearance.change_triggers);
  pushList(lines, "non_triggers", contract.appearance.non_triggers);
  pushList(lines, "style_constraints", contract.appearance.style_constraints);
  pushScalar(
    lines,
    "appearance_priority",
    contract.appearance.appearance_priority ?? contract.rich?.appearance_priority,
  );

  lines.push("", "## Scene Anchors");
  pushList(lines, "plausible_locations", contract.scene.plausible_locations);
  pushList(lines, "plausible_activities", contract.scene.plausible_activities);
  pushList(lines, "rare_but_possible_scenes", contract.scene.rare_but_possible_scenes);
  pushList(lines, "implausible_or_rare_locations", contract.scene.implausible_or_rare_locations);
  pushList(lines, "implausible_or_rare_activities", contract.scene.implausible_or_rare_activities);

  lines.push("", "## Constraint Rules");
  pushList(lines, "must", contract.constraints.must, true);
  pushList(lines, "should", contract.constraints.should, true);
  pushList(lines, "avoid", contract.constraints.avoid, true);

  return `${lines.join("\n")}\n`;
}
