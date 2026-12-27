import { PROFILE_NOTICES } from "../contracts/profile-notices";
import { renderPersonaProfileMarkdown } from "../profile/profile_renderer";
import { isPlainRecord } from "../lib/guards";
import type { InterviewSessionState, PersonaContractV1, PersonaWorkspaceDraftFiles } from "../types/persona_contract";
import { draftingBrief } from "./drafting";
import { resolvePluginRootDir } from "./mbti_lookup";

// The model supplies original scenes and voice. The confirmed interview is the
// sole source of identity, geography, preferences and managed file structure.
const fields = {
  origin: "One fresh biographical paragraph, 3–5 sentences. Include the exact sampled origin and tension, a formative choice and its cost.",
  work: "One concrete work decision and limitation appropriate to this occupation and age.",
  home: "A detail of life at home consistent with the sampled environment. No address.",
  habit: "An independent recurring activity connected to a hobby.",
  place: "A plausible local place category, no proper name.",
  temperament: "Temperament in an ordinary situation.",
  feeling: "How feelings show through everyday behavior.",
  disagreement: "How a disagreement plays out in practice.",
  tradeoff: "One first-person sentence about a personal tradeoff. No second person or references to a user.",
  decision: "One first-person sentence showing a decision and its cost. No second person.",
  voice: "A short example of natural speech with the sampled cadence and humor.",
  boundary: "One personal limit or refusal, in first person.",
  homeOutfit: "Specific everyday clothing at home, include colors.",
  outingOutfit: "One concrete street outfit with colors and garments, no brands.",
  sportsOutfit: "One exercise outfit.",
};
export const portraitSchema = {
  type: "object", additionalProperties: false, required: Object.keys(fields),
  properties: Object.fromEntries(Object.entries(fields).map(([name, description]) =>
    [name, { type: "string", minLength: 1, maxLength: 600, description }])),
};

export function renderPortrait(value: unknown, state: InterviewSessionState): PersonaWorkspaceDraftFiles {
  const brief = draftingBrief(state, resolvePluginRootDir());
  const s = brief.sample;
  const d = s?.disposition;
  if (!s || !d || !brief.soul_template || !brief.user || !brief.memory) throw new Error("Verified interview required");
  if (!isPlainRecord(value) || Object.keys(value).some(k => !Object.hasOwn(fields, k))) throw new Error("Invalid portrait");
  const prose = (key: keyof typeof fields) => {
    const text = value[key];
    if (typeof text !== "string" || !text.trim() || text.length > 600 || /[\r\n]|<!--|-->/u.test(text)) {
      throw new Error("Invalid portrait field " + key);
    }
    return text.trim();
  };
  const en = state.interview_language === "en";
  const language = en ? "English" : "中文";
  const area = s.country_code === "CN" ? s.home_area : s.country_code + "/" + s.home_area;
  const name = state.persona_name!;
  const age = String(state.persona_age);
  const home = en ? "living room" : "家中客厅";
  const contract: PersonaContractV1 = {
    schema_version: "1.0",
    rich: { persona_id: name.toLowerCase(), primary_language: language, display_name: name, age,
      gender: state.persona_gender, mbti: state.persona_mbti, life_stage: age + (en ? " years old" : " 岁") },
    identity: { home_city: s.home_city, home_country: s.home_country, home_area: s.home_area, home_timezone: s.home_timezone,
      base_environment: [home, area, s.environment].join(" · "), living_style: prose("home"),
      common_zones: [home, prose("place")], routine_context: [prose("habit")],
      occupation_style: s.occupation + " · " + prose("work") },
    soul: { temperament: prose("temperament"), emotional_style: prose("feeling"), values: [d.drive],
      social_style: d.conflict + " · " + prose("disagreement"), cognitive_style: d.decision + " · " + prose("decision"),
      aesthetic_bias: s.aesthetic },
    memory: { long_term_habits: [prose("habit")], long_term_preferences: [...s.hobbies],
      durable_commitments: [], recurring_patterns: [], important_non_temporal_facts: [] },
    rhythm: { weekday_bias: [prose("work")], weekend_bias: [prose("habit")],
      morning_bias: [], afternoon_bias: [], evening_bias: [], late_night_bias: [] },
    appearance: { default_home_style: prose("homeOutfit"), default_outing_style: prose("outingOutfit"),
      default_exercise_style: prose("sportsOutfit"), change_triggers: en ? ["exercise", "outing"] : ["运动", "出门"],
      non_triggers: [en ? "photo" : "拍照"], style_constraints: [s.aesthetic] },
    scene: { plausible_locations: [home, prose("place")], plausible_activities: [...s.hobbies],
      rare_but_possible_scenes: [], implausible_or_rare_locations: [], implausible_or_rare_activities: [] },
    constraints: { must: [prose("boundary")], should: [d.drive], avoid: [s.tension] },
  };
  const truth = (motif: string, key: "tradeoff" | "decision") =>
    "- " + motif + " · " + prose(key);
  const core = [truth(d.tradeoff, "tradeoff"), truth(d.decision, "decision")].join("\n");
  const soul = brief.soul_template.replace("${persona_origin_paragraph}", () => prose("origin"))
    .replace("<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->", marker => core + "\n" + marker);
  const { consent, continuity } = PROFILE_NOTICES[state.interview_language];
  const identity = { Name: name, Creature: en ? "Person" : "人", Vibe: prose("temperament"), Emoji: "🌿",
    Age: age, Gender: state.persona_gender, City: s.home_city, "Home Country": s.home_country,
    "Home Timezone": s.home_timezone, Language: language, MBTI: state.persona_mbti };
  return {
    "persona/PERSONA_PROFILE.md": renderPersonaProfileMarkdown(contract),
    "IDENTITY.md": Object.entries(identity).map(([key, text]) => "- " + key + ": " + text).join("\n") + "\n",
    "USER.md": brief.user + "\n",
    "MEMORY.md": brief.memory + "\n",
    "SOUL.md": [soul, "## Boundaries", prose("boundary"), consent, "## Vibe",
      [d.cadence, d.humor, prose("voice")].join(" · "), "## Continuity", continuity].join("\n\n") + "\n",
  };
}
