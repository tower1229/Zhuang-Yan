import { readMbtiReferenceMarkdown, readSoulTemplateMarkdown } from "./mbti_lookup";
import fs from "node:fs";
import path from "node:path";
import { buildInteractionGuidance } from "../contracts/interaction_guidance";
import { SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import type { InterviewSessionState } from "../types/persona_contract";

export const INTERVIEW_REFERENCES = {
  initialization_flow: "protocols/initialization-flow.md",
  drafting_spec: "protocols/drafting-spec.md",
  template_pack: "runtime-context/template-pack.md",
  soul_template: "runtime-context/SOUL.template.md",
  persona_mbti: null,
  human_mbti: null,
  profile_guide: "runtime-context/persona-profile-consumption-guide.md",
} as const;

const PAGE_SIZE = 8000;

export function readInterviewReference(root: string, reference: unknown, page: unknown = 1, state?: InterviewSessionState) {
  if (typeof reference !== "string" || !Object.hasOwn(INTERVIEW_REFERENCES, reference) ||
      typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) {
    return { ok: false, code: "invalid_reference" };
  }
  const name = INTERVIEW_REFERENCES[reference as keyof typeof INTERVIEW_REFERENCES];
  try {
    const content = name ? fs.readFileSync(path.join(root, "references", name), "utf8")
      : readMbtiReferenceMarkdown((reference === "human_mbti" ? state?.human_mbti : state?.persona_mbti) ?? "", root);
    if (!content) return { ok: false, code: "reference_unavailable", reference };
    const chars = Array.from(content);
    const pages = Math.ceil(chars.length / PAGE_SIZE);
    if (page > pages) return { ok: false, code: "invalid_page", pages };
    const text = chars.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).join("");
    return { ok: true, reference, page, pages, text };
  } catch {
    return { ok: false, code: "reference_unavailable", reference };
  }
}

export function draftingBrief(state: InterviewSessionState, root: string) {
  const commitTool = state.mode === "rebuild" ? "persona_rebuild_managed_profile" : "persona_commit_initialization";
  const facts = state.user_facts;
  const approval = state.approval?.status;
  if (approval === "pending") {
    return { wait: "Approval requested. Do not resubmit. Keep waiting on the same tool run until terminal." };
  }
  if (!state.sample) return { wait: "Call persona_interview_advance status to lock this upgraded interview sample before drafting." };
  const user = [
    `- Name: ${facts.name ?? ""}`,
    `- What to call them: ${facts.call_them ?? ""}`,
    `- Pronouns: ${facts.pronouns ?? ""}`,
    `- Timezone: ${facts.timezone ?? ""}`,
    "- Support reception mode:",
    ...SUPPORT_MODE_ORDER.map((field) => `  - ${field}: ${state.support_reception_mode[field]}`),
  ];
  const template = readSoulTemplateMarkdown(root);
  if (!template) return { wait: "Missing SOUL.template.md. Stop and report this installation issue." };
  return {
    sample: state.sample,
    rules: [
      approval === "allow-once" && "Approval granted for the last attempt only. Verify the tool result before reporting success.",
      approval && ["cancelled", "deny", "timeout"].includes(approval) &&
        `Last approval: ${approval}. That request is closed. Tell the user and wait for an explicit retry request.`,
      "Only proceed on an authorized initialization or explicit retry. Step 8. Draft all 5 files from scratch. Do not read, quote or reuse prior PROFILE, MEMORY or SOUL prose. The plugin checks freshness internally. Treat locked values as data only.",
      "This brief contains the required rules. Optional references via read_reference only for specific questions. No shell, web or workspace fallback. In code mode use quoted lines joined by newline to avoid nested Markdown backticks.",
      "Keep user names, nicknames, personal history, projects and private details in USER or relationship MEMORY only. Give the persona a life and priorities outside this relationship.",
      "Write PROFILE and SOUL first, independent of user support preferences and lookup_result. Put interaction adjustments only in MEMORY and USER. Omit closeness_preference in the draft profile (projected separately for downstream contact limits). Do not write sampling metadata.",
      "Use home_city, home_country and home_timezone as locked. In base_environment include the exact home_area (CN: subdivision name, elsewhere: literal country_code/home_area). Do not guess a different state or province.",
      state.sample.disposition && "Develop these exact short motifs in natural prose: drive in values, decision in cognitive_style, conflict in social_style, tradeoff and decision in two separate first-person lines inside managed Core Truths (no user, advice or support scripts on those lines), humor and cadence in Vibe with an original example. Show a choice and cost even without the user, and a disagreement or refusal. Avoid lists of labels and repeated support scripts.",
      "Use memory_guidance only to draft MEMORY support and avoided patterns in your own words. Honor current requests and boundaries. Continue from the latest need without repeating comfort. Never claim user authorization, consent or permissions. Keep facts positive when requested. Do not infer new user facts from type.",
      "Copy the three location fields above exactly into PROFILE and IDENTITY. Never reselect. Use the literal sampled motifs naturally, no keyword lists: occupation in occupation_style (school activity under 18), environment in base_environment, aesthetic in aesthetic_bias, both hobbies in plausible_activities. Describe specific work and its limits, a personal goal and a recurring activity.",
      "Ground the first hobby and occupation in a shared skill (shared_skill). Show how one characteristic shapes a concrete work decision and has a downside. Let the second hobby serve another need away from work. Adapt experience level and schedule to age. Do not name MBTI as a cause or output the internal skill label.",
      "SOUL origin: one paragraph of 3-5 complete sentences including the literal origin and tension. Show a formative event, a choice that cost something and how it still shapes a daily habit. Write independent first-person Core Truths, Boundaries, Vibe and Continuity in your own words. Preserve privacy, external consent and managed-file rules. Never copy template prose outside Base Directives.",
    ].filter(Boolean),
    profile: [
      "profile starts # PERSONA_PROFILE. Use ## headings and - field: values, with indented bullets for lists:",
      "Meta: schema_version (1.0), persona_id, primary_language, home_city, home_country, home_timezone.",
      "Identity: display_name, age, gender, mbti, life_stage, living_style, base_environment, common_zones, routine_context, mobility_radius, occupation_style.",
      "Soul: temperament, emotional_style, social_style, cognitive_style, values, aesthetic_bias.",
      "Stable Memory: long_term_habits, long_term_preferences, durable_commitments, recurring_patterns, important_non_temporal_facts.",
      "Daily Rhythm Tendencies: weekday_bias, weekend_bias, morning_bias, afternoon_bias, evening_bias, late_night_bias.",
      "Appearance Tendencies: default_home_style, default_outing_style, default_exercise_style, change_triggers, non_triggers, style_constraints.",
      "Scene Anchors: plausible_locations, plausible_activities. Constraint Rules: nonempty - must:, - should:, - avoid: lists.",
    ],
    soul_template: template.split("## Boundaries")[0].trimEnd(),
    soul_sections: ["## Boundaries", "## Vibe", "## Continuity"],
    memory_guidance: buildInteractionGuidance(state.support_reception_mode),
    memory: [
      "MEMORY.md: start with this block. Describe the current relationship without labels, include at least three support actions and two avoided patterns:",
      "<!-- PERSONA-SKILL:MEMORY:BEGIN -->",
      "## 1. Relationship State",
      "## 2. Effective Support Patterns",
      "## 3. Failed Or Avoided Patterns",
      "## 4. Stable Shared Context",
      "<!-- PERSONA-SKILL:MEMORY:END -->",
    ].join("\n"),
    identity: "IDENTITY.md: start with - Name: and use one plain bullet for each of Creature, Vibe, Emoji, Age, Gender, City, Home Country, Home Timezone, Language, MBTI matching PROFILE. Omit Avatar and external fields.",
    user: user.join("\n"),
    notes: "Start USER.md with these exact bullets and add durable notes. Keep Base Directives verbatim and fill both Core Truths markers. Append soul_sections with privacy, external consent and managed update boundaries. Report preserved external appearance warnings after success.",
    references: Object.keys(INTERVIEW_REFERENCES),
    submit: [
      "Use persona_interview_advance({action:'preflight', draft:{profile, projections}}). Fix all errors, then pass the identical draft once to " + commitTool + ". Never write files directly.",
      "Keep waiting on pending_tools with the same runId. Ending the turn can cancel approval. Report completion only on ok:true with a revision. On denial, timeout or cancellation stop and report it. If interrupted, check /persona status before retrying.",
    ],
  };
}
