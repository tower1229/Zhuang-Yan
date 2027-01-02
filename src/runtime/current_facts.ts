import { validateProfile } from "../quality/profile_validation";
import { PROFILE } from "../profile/workspace_draft";
import { hash, readTarget } from "../profile/workspace_files";
import { resolveHome } from "../geography";
import type { StoredPersonaRecordV2 } from "../types/persona_contract";

/** History selects the domains. Only current, scoped values can reach the prompt. */
function factFields({ contract, last_evolutions: changed }: StoredPersonaRecordV2) {
  const { identity, appearance, soul, memory, scene } = contract;
  const city = resolveHome(identity);
  const facts: Record<string, unknown> = {};
  const fits = (field: string, value: unknown) => JSON.stringify({ ...facts, [field]: value }).length <= 4096;
  const add = (field: string, value: unknown) => {
    if (value !== undefined && fits(field, value)) facts[field] = value;
  };
  const recent = (field: string, items: readonly string[]) => {
    const kept: string[] = [];
    for (const item of items.slice(-4).reverse()) {
      if (fits(field, [item, ...kept])) kept.unshift(item);
    }
    if (kept.length) facts[field] = kept;
  };
  if (city && (changed.relocation || changed.living_environment_change)) {
    add("home_city", identity.home_city);
    add("home_city_id", city.id);
    add("home_timezone", identity.home_timezone);
    if (identity.base_environment_city_id === city.id) add("base_environment", identity.base_environment);
  }
  if (changed.career_change) add("occupation_style", identity.occupation_style);
  if (changed.appearance_style_shift) {
    add("default_home_style", appearance.default_home_style);
    add("default_outing_style", appearance.default_outing_style);
    add("default_exercise_style", appearance.default_exercise_style);
    add("aesthetic_bias", soul.aesthetic_bias);
    recent("style_constraints", appearance.style_constraints);
  }
  if (changed.durable_rhythm_change) add("windows", contract.world_rhythm_constraints);
  if (changed.durable_habit_change) {
    recent("long_term_habits", memory.long_term_habits);
    recent("durable_commitments", memory.durable_commitments);
    recent("important_non_temporal_facts", memory.important_non_temporal_facts);
    recent("plausible_activities", scene.plausible_activities);
  }
  // A v1 location list has no per-entry city binding across a move.
  if (changed.living_environment_change && !changed.relocation) {
    recent("common_zones", identity.common_zones);
    recent("plausible_locations", scene.plausible_locations);
  }
  return facts;
}

export function currentFacts(record: StoredPersonaRecordV2, dir = record.workspace_dir) {
  const facts = factFields(record);
  if (!Object.keys(facts).length) return;
  try {
    const profile = readTarget(dir, PROFILE).text;
    if (!profile) return;
    if (hash(profile) !== record.projection_recovery.baseline?.[PROFILE]) {
      const parsed = validateProfile(profile, "legacy");
      if (parsed.errors.length || parsed.parseWarnings.length) return;
      const published = factFields({ ...record, contract: parsed.contract });
      const location = ["home_city", "home_city_id", "home_timezone", "base_environment", "common_zones", "plausible_locations"];
      const differs = (key: string) => JSON.stringify(facts[key]) !== JSON.stringify(published[key]);
      if (location.some(differs)) for (const key of location) delete facts[key];
      for (const key of Object.keys(facts)) if (differs(key)) delete facts[key];
    }
    return Object.keys(facts).length ? JSON.stringify(facts) : undefined;
  } catch {
    // Unreadable external edits suppress profile claims, never the independent USER preferences.
    return;
  }
}
