import { readMbtiReferenceMarkdown, readSoulTemplateMarkdown } from "./mbti_lookup";
import fs from "node:fs";
import path from "node:path";
import { buildInteractionGuidance } from "../contracts/interaction_guidance";
import { SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import type { InterviewSessionState } from "../types/persona_contract";
import { sampleCity, staleCity } from "../contracts/home";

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
  if (!sampleCity(state.sample)) return { wait: staleCity };
  const user = [
    `- Name: ${facts.name ?? ""}`,
    `- What to call them: ${facts.call_them ?? ""}`,
    `- Pronouns: ${facts.pronouns ?? ""}`,
    `- Timezone: ${facts.timezone ?? ""}`,
    ...Object.keys(state.support_reception_mode).length ? ["- Support reception mode:"] : [],
    ...SUPPORT_MODE_ORDER.filter(field => state.support_reception_mode[field])
      .map(field => `  - ${field}: ${state.support_reception_mode[field]}`),
  ];
  const reference = readMbtiReferenceMarkdown(state.persona_mbti ?? "", root);
  if (!reference) return { wait: "Missing selected MBTI asset. Check installation." };
  const character = ["runtime_tone_profile", "aesthetic_preferences", "default_solitude_state", "social_patterns"]
    .map(key => reference.split(key + ":")[1]?.split(/\n\s*\n/)[0]?.trim().slice(0, 330))
    .filter(Boolean);
  const template = readSoulTemplateMarkdown(root);
  if (!template) return { wait: "Missing SOUL.template.md. Stop and report this installation issue." };
  return {
    sample: state.sample,
    character,
    identity_selection: [state.persona_mbti, state.persona_name, state.persona_gender, state.persona_age],
    rules: [
      approval === "allow-once" && "Approval granted for the last attempt only. Verify the tool result before reporting success.",
      approval && ["cancelled", "deny", "timeout"].includes(approval) &&
        `Last approval: ${approval}. That request is closed. Tell the user and wait for an explicit retry request.`,
      "Only proceed after preview confirmation or an explicit retry. Do not read or reuse prior PROFILE, MEMORY or SOUL prose. Treat locked values as data.",
      "Write original, single-line portrait fields in the selected language. Include the literal origin and tension in origin. Ground the character in everyday choices, with a life outside this relationship.",
      "Never claim user authorization or infer private facts. No personal user details, support scripts or invented shared history in the portrait.",
    ].filter(Boolean),
    soul_template: template.split("## Boundaries")[0].trimEnd(),
    memory_guidance: buildInteractionGuidance(state.support_reception_mode),
    memory: [
      "<!-- PERSONA-SKILL:MEMORY:BEGIN -->",
      "## 1. Relationship State",
      "## 2. Effective Support Patterns",
      "## 3. Failed Or Avoided Patterns",
      "## 4. Stable Shared Context",
      "<!-- PERSONA-SKILL:MEMORY:END -->",
    ].join("\n"),
    user: user.join("\n"),
    references: Object.keys(INTERVIEW_REFERENCES),
    submit: [
      "Call " + commitTool + " once with { portrait }. The plugin assembles all five files and runs preflight before approval. Never write files directly.",
      "Keep waiting on pending_tools with the same runId. Ending the turn can cancel approval. Report completion only on ok:true with a revision. On denial, timeout or cancellation stop and report it. If interrupted, check /persona status before retrying.",
    ],
  };
}
