import { parseClosenessPreference } from "../contracts/support_reception";
import { emptyPersonaContract, type PersonaContractV1, type PersonaRichMetadata } from "../types/persona_contract";
import { type ParsedPersonaProfile, parseWorldRhythmConstraintsText } from "./profile_parser";

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).trim()).filter(Boolean);
  }
  const single = asString(value);
  return single ? [single] : [];
}

export function buildPersonaContractFromProfile(parsed: ParsedPersonaProfile): PersonaContractV1 {
  const contract = emptyPersonaContract();
  if (!parsed.found) return contract;

  const meta = parsed.sections.meta;
  const homeCity = asString(meta?.home_city);
  const homeCountry = asString(meta?.home_country);
  const homeTimezone = asString(meta?.home_timezone);
  if (homeCity) contract.identity.home_city = homeCity;
  const homeArea = asString(meta?.home_area);
  const homeCityId = asString(meta?.home_city_id);
  if (homeArea) contract.identity.home_area = homeArea;
  if (homeCityId) contract.identity.home_city_id = homeCityId;
  if (homeCountry) contract.identity.home_country = homeCountry;
  if (homeTimezone) contract.identity.home_timezone = homeTimezone;

  const identity = parsed.sections.identity;
  const livingStyle = asString(identity?.living_style);
  const occupationStyle = asString(identity?.occupation_style);
  const baseEnvironment = asString(identity?.base_environment);
  if (livingStyle) contract.identity.living_style = livingStyle;
  if (occupationStyle) contract.identity.occupation_style = occupationStyle;
  if (baseEnvironment) contract.identity.base_environment = baseEnvironment;
  const environmentCity = asString(identity?.base_environment_city_id);
  if (environmentCity) contract.identity.base_environment_city_id = environmentCity;
  contract.identity.common_zones = asList(identity?.common_zones);
  contract.identity.routine_context = asList(identity?.routine_context);

  const soul = parsed.sections.soul;
  const temperament = asString(soul?.temperament);
  const emotionalStyle = asString(soul?.emotional_style);
  const socialStyle = asString(soul?.social_style);
  const cognitiveStyle = asString(soul?.cognitive_style);
  const aestheticBias = asString(soul?.aesthetic_bias);
  const closenessPreference = parseClosenessPreference(
    soul?.closeness_preference ?? meta?.closeness_preference,
  );
  if (temperament) contract.soul.temperament = temperament;
  if (emotionalStyle) contract.soul.emotional_style = emotionalStyle;
  if (socialStyle) contract.soul.social_style = socialStyle;
  if (cognitiveStyle) contract.soul.cognitive_style = cognitiveStyle;
  if (aestheticBias) contract.soul.aesthetic_bias = aestheticBias;
  if (closenessPreference) contract.soul.closeness_preference = closenessPreference;
  contract.soul.values = asList(soul?.values);

  const stableMemory = parsed.sections.stable_memory;
  contract.memory.long_term_habits = asList(stableMemory?.long_term_habits);
  contract.memory.long_term_preferences = asList(stableMemory?.long_term_preferences);
  contract.memory.durable_commitments = asList(stableMemory?.durable_commitments);
  contract.memory.recurring_patterns = asList(stableMemory?.recurring_patterns);
  contract.memory.important_non_temporal_facts = asList(stableMemory?.important_non_temporal_facts);

  const rhythm = parsed.sections.daily_rhythm_tendencies;
  contract.rhythm.weekday_bias = asList(rhythm?.weekday_bias);
  contract.rhythm.weekend_bias = asList(rhythm?.weekend_bias);
  contract.rhythm.morning_bias = asList(rhythm?.morning_bias);
  contract.rhythm.afternoon_bias = asList(rhythm?.afternoon_bias);
  contract.rhythm.evening_bias = asList(rhythm?.evening_bias);
  contract.rhythm.late_night_bias = asList(rhythm?.late_night_bias);

  const rawConstraints = parsed.raw_world_rhythm_constraints ?? asString(rhythm?.world_rhythm_constraints);
  if (rawConstraints) {
    const parsedConstraints = parseWorldRhythmConstraintsText(rawConstraints);
    if (parsedConstraints) {
      contract.world_rhythm_constraints = parsedConstraints;
    }
  }

  const appearance = parsed.sections.appearance_tendencies;
  const defaultHomeStyle = asString(appearance?.default_home_style);
  const defaultOutingStyle = asString(appearance?.default_outing_style);
  const defaultExerciseStyle = asString(appearance?.default_exercise_style);
  const appearancePriority = asString(appearance?.appearance_priority);
  if (defaultHomeStyle) contract.appearance.default_home_style = defaultHomeStyle;
  if (defaultOutingStyle) contract.appearance.default_outing_style = defaultOutingStyle;
  if (defaultExerciseStyle) contract.appearance.default_exercise_style = defaultExerciseStyle;
  if (appearancePriority) contract.appearance.appearance_priority = appearancePriority;
  contract.appearance.change_triggers = asList(appearance?.change_triggers);
  contract.appearance.non_triggers = asList(appearance?.non_triggers);
  contract.appearance.style_constraints = asList(appearance?.style_constraints);

  const scene = parsed.sections.scene_anchors;
  contract.scene.plausible_locations = asList(scene?.plausible_locations);
  contract.scene.plausible_activities = asList(scene?.plausible_activities);
  contract.scene.rare_but_possible_scenes = asList(scene?.rare_but_possible_scenes);
  contract.scene.implausible_or_rare_locations = asList(scene?.implausible_or_rare_locations);
  contract.scene.implausible_or_rare_activities = asList(scene?.implausible_or_rare_activities);

  const constraints = parsed.sections.constraint_rules;
  contract.constraints.must = asList(constraints?.must);
  contract.constraints.should = asList(constraints?.should);
  contract.constraints.avoid = asList(constraints?.avoid);

  const personaId = asString(meta?.persona_id);
  const primaryLanguage = asString(meta?.primary_language);
  const displayName = asString(identity?.display_name);
  const age = asString(identity?.age);
  const gender = asString(identity?.gender);
  const mbti = asString(identity?.mbti);
  const lifeStage = asString(identity?.life_stage);
  const mobilityRadius = asString(identity?.mobility_radius);

  const rich: PersonaRichMetadata = {
    ...(personaId ? { persona_id: personaId } : {}),
    ...(primaryLanguage ? { primary_language: primaryLanguage } : {}),
    ...(displayName ? { display_name: displayName } : {}),
    ...(age ? { age } : {}),
    ...(gender ? { gender } : {}),
    ...(mbti ? { mbti } : {}),
    ...(lifeStage ? { life_stage: lifeStage } : {}),
    ...(mobilityRadius ? { mobility_radius: mobilityRadius } : {}),
    ...(aestheticBias ? { aesthetic_bias: aestheticBias } : {}),
    ...(appearancePriority ? { appearance_priority: appearancePriority } : {}),
  };
  if (Object.keys(rich).length > 0) {
    contract.rich = rich;
  }

  return contract;
}
