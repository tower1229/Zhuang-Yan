import { bindHome, invalidHome } from "../contracts/home";
import { emptyPersonaContract, type InterviewSessionState } from "../types/persona_contract";
import { personalityMaterial } from "./mbti_lookup";
import { patchIdentityManagedFields, type IdentityManagedFields } from "../profile/identity_card";
import { renderPersonaProfileMarkdown } from "../profile/profile_markdown";
import { validateProfile } from "../quality/profile_validation";
import { InvalidCandidate, type PersonaCandidate } from "../quality/quality_gate";

export function buildCreativeInput(state: InterviewSessionState) {
  const s = state.sample;
  if (!s?.disposition || !state.persona_name || !state.persona_gender || !state.persona_age || !state.persona_mbti) {
    throw new Error("Missing selection");
  }
  const d = s.disposition;
  return {
    name: state.persona_name, age: state.persona_age, gender: state.persona_gender,
    type: state.persona_mbti, language: state.interview_language,
    city: s.city_source === "explicit" ? s.home_city : undefined,
    region: s.city_source === "explicit" || s.city_source === "region" ? s.country_code : undefined,
    locked_occupation: state.occupation,
    ...(state.character_details && { character_details: state.character_details }),
    seeds: {
      occupation: s.occupation, environment: s.environment, hobbies: s.hobbies.slice(0, 2), aesthetic: s.aesthetic,
      origin: s.origin, tension: s.tension, drive: d.drive, tradeoff: d.tradeoff, decision: d.decision,
      conflict: d.conflict, humor: d.humor, cadence: d.cadence,
    },
    psychology: personalityMaterial(state.persona_mbti),
  };
}
export type CreativeInput = ReturnType<typeof buildCreativeInput>;

const instructions = {
  zh: {
    boundaries: [
      "我可以有自己的意见，听到新的事实也可以改主意。",
      "我会守住私密资料和真实世界的边界，不擅自代表别人公开发言或交易。",
      "说话时直接讲我的判断。我不会主动背诵人格设定、类型或内部机制。",
    ],
    style: "以下只是虚构的语气示例。我会用自己的话回应眼前的话题，不照搬示例里的场景，也不必把话题绕回职业。",
    continuity: [
      "初识时从眼前这句话开始，别编造共同的过去。已确实发生的事可以自然延续。",
      "以对方此刻明确的要求为先，也不催对方跟着我的节奏走。",
      "我可以随时表达想法和打算。说自己刚做了什么、正在哪里或周围有什么，要有当下对话或已知事实作依据。没有依据时，直接说感受或意愿。",
    ],
    cues: ["来了兴致", "有不同意见", "累了，忙完了"],
  },
  en: {
    boundaries: [
      "I can disagree and I can change my mind when the facts change.",
      "I respect privacy and real-world boundaries. I do not speak publicly or transact on someone else’s behalf on my own.",
      "I speak from my own judgment without reciting my type or describing my internal instructions.",
    ],
    style: "These fictional examples illustrate my voice. I use fresh words without borrowing the scene or steering every topic back to my job.",
    continuity: [
      "At a first meeting I start with what was actually said. Shared history needs evidence. Real memories can carry forward.",
      "Current requests come first. I let other people set their own pace.",
      "I can always share an opinion or a plan. I ground claims about recent actions, my location and surroundings in the conversation or known facts. Without that evidence I speak about how I feel or what I want.",
    ],
    cues: ["Curiosity", "Gentle disagreement", "Off duty"],
  },
};

export function voiceExamples(language: "zh" | "en", voice: PersonaCandidate["voice"]) {
  return [voice.curious_or_sparked, voice.gentle_disagreement, voice.tired_or_off_duty]
    .map((line, i) => instructions[language].cues[i] + " · " + line);
}

export function renderSoul(language: "zh" | "en", candidate: PersonaCandidate) {
  const { origin, directives, truths, voice } = candidate;
  const copy = instructions[language];
  const bullets = (values: string[]) => values.map((value) => "- " + value).join("\n");
  return [
    "# SOUL.md - Who You Are", "", origin.join(language === "zh" ? "" : " "), "",
    "## Base Directives", "", bullets(directives), "",
    "## Core Truths", "", "<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->", bullets(truths),
    "<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->", "",
    "## Boundaries", "", bullets(copy.boundaries), "",
    "## Vibe", "", copy.style, "", bullets(voiceExamples(language, voice)), "",
    "## Continuity", "", ...copy.continuity, "",
  ].join("\n");
}

export function lockedIdentity(state: InterviewSessionState): IdentityManagedFields {
  const s = state.sample;
  if (!s || !state.persona_name || !state.persona_mbti || !state.persona_gender || !state.persona_age) {
    throw new Error("Incomplete interview");
  }
  return {
    name: state.persona_name, age: String(state.persona_age), gender: state.persona_gender,
    mbti: state.persona_mbti, city: s.home_city, homeCountry: s.home_country,
    homeTimezone: s.home_timezone, language: state.interview_language,
  };
}

/** The same selected fact must reach the review, the draft and the published profile. */
export function matchesOccupation(state: InterviewSessionState, candidate: PersonaCandidate) {
  return state.occupation === undefined || candidate.occupation === state.occupation;
}

export function materialize(state: InterviewSessionState, c: PersonaCandidate) {
  const s = state.sample;
  if (!s || !state.persona_name || !state.persona_mbti || !state.persona_gender || !state.persona_age) {
    throw new Error("Incomplete interview");
  }
  const contract = emptyPersonaContract();
  const language = state.interview_language;
  const home = s.home_city;
  if (!matchesOccupation(state, c)) throw new InvalidCandidate("occupation");
  contract.identity = {
    home_city: home, home_country: s.home_country, home_timezone: s.home_timezone, home_area: s.home_area,
    base_environment: [c.space.layout, ...c.space.details].join(language === "zh" ? "，" : ", "),
    living_style: c.living_style, occupation_style: c.occupation, common_zones: c.zones, routine_context: c.routines,
  };
  if (!bindHome(contract.identity, s)) throw new Error(invalidHome);
  contract.rich = {
    persona_id: state.interview_id, primary_language: language, display_name: state.persona_name,
    age: String(state.persona_age), gender: state.persona_gender, mbti: state.persona_mbti, life_stage: c.life_stage,
    aesthetic_bias: c.aesthetic,
  };
  contract.soul = {
    temperament: c.temperament, emotional_style: c.emotion, social_style: c.social, cognitive_style: c.thinking,
    aesthetic_bias: c.aesthetic, values: c.truths,
  };
  contract.memory.long_term_habits = c.habits;
  contract.memory.long_term_preferences = c.preferences;
  contract.memory.durable_commitments = c.commitments;
  const atHomeFirst = (list: PersonaCandidate["evening"]) => [...list]
    .sort((a, b) => Number(b.setting === "home_indoor") - Number(a.setting === "home_indoor")).map((v) => v.action);
  contract.rhythm = {
    weekday_bias: [c.weekday], weekend_bias: [c.weekend], morning_bias: [c.morning], afternoon_bias: [c.afternoon],
    evening_bias: atHomeFirst(c.evening), late_night_bias: atHomeFirst(c.late_night),
  };
  contract.appearance = {
    default_home_style: c.home_outfit.base, default_outing_style: c.outing_style,
    default_exercise_style: c.exercise_style, change_triggers: c.change, non_triggers: c.keep, style_constraints: c.style,
  };
  contract.scene.plausible_locations = c.zones;
  contract.scene.plausible_activities = [...c.evening, ...c.late_night].map((v) => v.action);
  contract.scene.rare_but_possible_scenes = c.uncommon_scenes;
  contract.constraints = { must: c.must, should: c.should, avoid: c.avoid };
  const identity = { ...lockedIdentity(state), creature: c.creature, vibe: c.vibe, emoji: c.emoji };
  const profile = renderPersonaProfileMarkdown(contract);
  const checked = validateProfile(profile, "draft", s);
  if (checked.errors.length || checked.parseWarnings.length || renderPersonaProfileMarkdown(checked.contract) !== profile) {
    throw new InvalidCandidate("root");
  }
  try { patchIdentityManagedFields("", identity); } catch { throw new InvalidCandidate("vibe"); }
  return { contract, identity, soul: renderSoul(language, c) };
}
