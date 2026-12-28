import fs from "node:fs";
import path from "node:path";
import { sampleCity, staleCity } from "../contracts/home";
import { buildInteractionGuidance } from "../contracts/interaction_guidance";
import { SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import { resolveAgeBand } from "../sampling/persona_sample";
import type { InterviewSessionState, PersonaAgeBand } from "../types/persona_contract";
import { readMbtiReferenceMarkdown, readSoulTemplateMarkdown } from "./mbti_lookup";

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
const MBTI_EXCERPT_KEYS = [
  "runtime_tone_profile",
  "aesthetic_preferences",
  "default_solitude_state",
  "social_patterns",
] as const;
const MAX_SECTION_CHARS = 600;

export function readInterviewReference(
  root: string,
  reference: unknown,
  page: unknown = 1,
  state?: InterviewSessionState,
) {
  if (
    typeof reference !== "string" ||
    !Object.hasOwn(INTERVIEW_REFERENCES, reference) ||
    typeof page !== "number" ||
    !Number.isSafeInteger(page) ||
    page < 1
  ) {
    return { ok: false, code: "invalid_reference" };
  }
  const name = INTERVIEW_REFERENCES[reference as keyof typeof INTERVIEW_REFERENCES];
  try {
    const content = name
      ? fs.readFileSync(path.join(root, "references", name), "utf8")
      : readMbtiReferenceMarkdown(
          (reference === "human_mbti" ? state?.human_mbti : state?.persona_mbti) ?? "",
          root,
        );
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

function extractMbtiSection(markdown: string, key: string): string | undefined {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const headerRe = new RegExp(`^${key}:\\s*$`);
  const startIndex = lines.findIndex((line) => headerRe.test(line));
  if (startIndex < 0) return undefined;

  const collected: string[] = [lines[startIndex]];
  let charCount = lines[startIndex].length;

  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "```") break;
    // Stop at next top-level YAML key (non-indented, non-empty line)
    if (line.length > 0 && !/^[ \t]/.test(line)) break;
    if (line.trim() === "") {
      // Allow blank lines inside a section only if the next non-empty line is still indented
      const nextNonEmpty = lines.slice(i + 1).find((candidate) => candidate.trim() !== "");
      if (!nextNonEmpty || !/^[ \t]/.test(nextNonEmpty) || nextNonEmpty.trim() === "```") break;
    }
    const nextLength = charCount + 1 + line.length;
    if (nextLength > MAX_SECTION_CHARS) break;
    collected.push(line);
    charCount = nextLength;
  }

  while (collected.length > 0 && collected[collected.length - 1].trim() === "") {
    collected.pop();
  }
  return collected.length > 1 ? collected.join("\n") : undefined;
}

function extractMbtiExcerpts(markdown: string): Record<string, string> {
  const excerpts: Record<string, string> = {};
  for (const key of MBTI_EXCERPT_KEYS) {
    const section = extractMbtiSection(markdown, key);
    if (section) excerpts[key] = section;
  }
  return excerpts;
}

function formatCanonicalUserMarkdown(state: InterviewSessionState): string {
  const facts = state.user_facts;
  const lines: string[] = [
    `- Name: ${facts.name ?? ""}`.trimEnd(),
    `- What to call them: ${facts.call_them ?? ""}`.trimEnd(),
    `- Pronouns: ${facts.pronouns ?? ""}`.trimEnd(),
    `- Timezone: ${facts.timezone ?? ""}`.trimEnd(),
  ];
  const populatedSupport = SUPPORT_MODE_ORDER.filter((field) => state.support_reception_mode[field]);
  if (populatedSupport.length > 0) {
    lines.push("- Support reception mode:");
    for (const field of populatedSupport) {
      lines.push(`  - ${field}: ${state.support_reception_mode[field]}`);
    }
  }
  if (facts.notes?.trim()) {
    const noteLines = facts.notes.replace(/\r\n/g, "\n").trim().split("\n");
    if (noteLines.length === 1) {
      lines.push(`- Notes: ${noteLines[0].trim()}`);
    } else {
      lines.push("- Notes:");
      for (const noteLine of noteLines) {
        const cleaned = noteLine.trim().replace(/^[-*]\s+/, "");
        if (cleaned) lines.push(`  - ${cleaned}`);
      }
    }
  }
  return lines.join("\n");
}

function lifeStageRule(ageBand: PersonaAgeBand): string {
  if (ageBand === "campus") {
    return "Age <= 22 defaults to campus / student / early-transition context. Let age drive life density, daily rhythm, appearance maturity, and mobility radius.";
  }
  return "Age drives life stage, life density, daily rhythm, appearance maturity, and mobility radius. Keep occupation, living environment, and daily schedule realistic for this age.";
}

export interface DraftingBriefWait {
  wait: string;
}

export interface DraftingBriefReady {
  wait?: undefined;
  commit_tool: "persona_commit_initialization" | "persona_rebuild_managed_profile";
  identity_selection: {
    human_mbti: string;
    persona_mbti: string;
    persona_name: string;
    persona_gender: string;
    persona_age: number | null;
    age_band: PersonaAgeBand;
    interview_language: "zh" | "en";
    life_stage_rule: string;
  };
  lookup_context: InterviewSessionState["lookup_result"] | null;
  support_reception_mode: InterviewSessionState["support_reception_mode"];
  interaction_guidance: string[];
  character: Record<string, string>;
  sample: NonNullable<InterviewSessionState["sample"]>;
  name_resonance_guidance: string;
  origin_arc_guidance: string;
  user: string;
  user_notes_preservation: string;
  soul_template: string;
  soul_contract: string[];
  memory_contract: string[];
  completion_rule: string;
  approval_note?: string;
  references: string[];
  submit: string[];
}

export type DraftingBriefResult = DraftingBriefWait | DraftingBriefReady;

export function draftingBrief(state: InterviewSessionState, root: string): DraftingBriefResult {
  const commitTool =
    state.mode === "rebuild" ? "persona_rebuild_managed_profile" : "persona_commit_initialization";
  const approval = state.approval?.status;
  if (approval === "pending") {
    return {
      wait: "Approval requested. Do not resubmit. Keep waiting on the same tool run until terminal.",
    };
  }
  if (!state.sample) {
    return {
      wait: "Call persona_interview_advance status to lock this upgraded interview sample before drafting.",
    };
  }
  if (!sampleCity(state.sample)) {
    return { wait: staleCity };
  }
  const reference = readMbtiReferenceMarkdown(state.persona_mbti ?? "", root);
  if (!reference) {
    return { wait: "Missing selected MBTI asset. Check installation." };
  }
  const template = readSoulTemplateMarkdown(root);
  if (!template) {
    return { wait: "Missing SOUL.template.md. Stop and report this installation issue." };
  }

  const ageBand = state.sample.age_band ?? resolveAgeBand(state.persona_age);
  const langLabel = state.interview_language === "en" ? "English" : "Chinese (中文)";
  const approvalNote =
    approval === "allow-once"
      ? "Approval granted for the last attempt only. Verify the tool result before reporting success."
      : approval && ["cancelled", "deny", "timeout"].includes(approval)
        ? `Last approval: ${approval}. That request is closed. Tell the user and wait for an explicit retry request.`
        : undefined;

  return {
    commit_tool: commitTool,
    identity_selection: {
      human_mbti: state.human_mbti ?? "",
      persona_mbti: state.persona_mbti ?? "",
      persona_name: state.persona_name ?? "",
      persona_gender: state.persona_gender ?? "",
      persona_age: state.persona_age ?? null,
      age_band: ageBand,
      interview_language: state.interview_language,
      life_stage_rule: lifeStageRule(ageBand),
    },
    lookup_context: state.lookup_result ?? null,
    support_reception_mode: state.support_reception_mode,
    interaction_guidance: buildInteractionGuidance(state.support_reception_mode),
    character: extractMbtiExcerpts(reference),
    sample: state.sample,
    name_resonance_guidance:
      "Stage 1 (Name Resonance): Derive a brief name_resonance_profile from persona_name first (use English cultural connotations for English names, Chinese cultural connotations for Chinese names) to calibrate aura, color temperature, and tone — never override MBTI, age, or city.",
    origin_arc_guidance:
      "Stage 3 (Origin Arc): Choose one of 6 archetypes (顺生型 / 自由试错型 / 早熟承担型 / 安静成形型 / 失落转译型 / 被偏爱型), draft a compact Origin Arc Card, and compress it into a natural 3-5 sentence Origin Paragraph. Treat sample.origin and sample.tension as optional anti-collapse inspiration hints only — do NOT force tragedy, flaws, or cost arcs onto 顺生型 / 被偏爱型 / 安静成形型 or any non-tragic archetype. At least 1 SOUL.md Core Truths rule must trace back to this origin arc.",
    user: formatCanonicalUserMarkdown(state),
    user_notes_preservation: state.user_facts.existing_notes
      ? "Existing USER.md Notes are automatically preserved and merged by targeted patching on commit. Do not copy unrelated private history into SOUL.md or PERSONA_PROFILE.md."
      : "Targeted patching preserves any existing USER.md Notes on commit. Keep USER.md clean and factual.",
    soul_template: template.split("## Boundaries")[0].trimEnd(),
    soul_contract: [
      `Write the ENTIRE SOUL.md in ${langLabel}, including ## Base Directives (NO English block inside a Chinese SOUL.md).`,
      "No full-paragraph _..._ italics and no mechanical tag prefixes like '先慢后快 · 反差 · '.",
      "Core Truths: Wrap 4-6 first-person behavioral principles inside unique <!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN --> and <!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END --> markers (at least 2 signal->action rules, grounded in independent choices and at least 1 fed by the Origin Arc; never paste user-support scripts as Core Truths).",
      "Boundaries: concrete behavioral boundaries including explicit anti-patterns.",
      "Vibe: natural, grounded everyday voice without generic AI clichés.",
      "Continuity: complete continuity section explaining how the persona stays grounded across sessions.",
    ],
    memory_contract: [
      "Wrap managed content in <!-- PERSONA-SKILL:MEMORY:BEGIN --> and <!-- PERSONA-SKILL:MEMORY:END --> with all 4 sections: ## 1. Relationship State, ## 2. Effective Support Patterns, ## 3. Failed Or Avoided Patterns, ## 4. Stable Shared Context.",
      "Translate execution_trigger_protocol and interaction_guidance into 3-4 concrete Effective Support Patterns and 2 concrete Failed Or Avoided Patterns.",
      "Never claim blanket user authorization or record old persona replacement history. External MEMORY.md content outside markers is preserved automatically.",
    ],
    completion_rule:
      "After ok: true, give a concise confirmation, mention any visual-consistency reminder if warnings are present, and greet the user in 1-2 natural in-character sentences. Do NOT list the 5 file paths or revision number, do NOT add helpdesk filler like '随时叫我就好', and ignore any earlier persona in the same chat.",
    approval_note: approvalNote,
    references: Object.keys(INTERVIEW_REFERENCES),
    submit: [
      "Optionally run persona_interview_advance({ action: \"preflight\", draft: { profile, projections } }) to verify all 5 files before approval.",
      `Call ${commitTool} once with { profile, projections: { "SOUL.md", "MEMORY.md", "IDENTITY.md", "USER.md" } }. Omit Avatar/Appearance from IDENTITY.md so third-party fields are preserved. Never write workspace files directly.`,
      "Keep waiting on the pending tool call until approval resolves. Report completion only on ok: true. On deny, timeout, or cancel, stop and inform the user.",
    ],
  };
}

export function buildDraftingDirectives(
  state: InterviewSessionState,
  brief: DraftingBriefResult,
): string {
  if ("wait" in brief && brief.wait) {
    return brief.wait;
  }
  const ready = brief as DraftingBriefReady;
  const langLabel = state.interview_language === "en" ? "English" : "Chinese (中文)";
  const lines: string[] = [
    ready.approval_note ??
      "The user confirmed the preview and the sample is locked. Execute the 5-stage derivation and commit now.",
    "",
    "### 5-Stage Derivation Pipeline",
    `1. ${ready.name_resonance_guidance}`,
    `2. Stage 2 (Life Stage & Locked Sample): ${ready.identity_selection.life_stage_rule} Use the locked city and anti-collapse anchors verbatim as factual grounding; do not invent contradictory cities, jobs, or shared history.`,
    `3. ${ready.origin_arc_guidance}`,
    "4. Stage 4 (Five-File Synthesis):",
    `   - persona/PERSONA_PROFILE.md: Complete, structured profile in ${langLabel} with the exact 8 canonical sections: Meta, Identity (with locked city/age/MBTI and age-driven life_stage), Soul, Stable Memory, Daily Rhythm Tendencies (>=3 time-of-day biases and optional world_rhythm_constraints), Appearance Tendencies (concrete everyday clothing & colors), Scene Anchors (plausible/implausible scenes), and Constraint Rules. Do NOT place origin_paragraph, name_resonance_profile, or execution_trigger_protocol into PERSONA_PROFILE.md.`,
    ...ready.soul_contract.map((rule) => `   - SOUL.md: ${rule}`),
    ...ready.memory_contract.map((rule) => `   - MEMORY.md: ${rule}`),
    "   - IDENTITY.md: Managed fields only (Name, Creature, Vibe, Emoji, Age, Gender, City, Home Country, Home Timezone, Language, MBTI). Omit Avatar and any external fields.",
    `   - USER.md: Use the canonical managed fields below. ${ready.user_notes_preservation}`,
    "5. Stage 5 (Preflight & Commit):",
    ...ready.submit.map((step) => `   - ${step}`),
    `   - Completion: ${ready.completion_rule}`,
    "",
    "### Locked Drafting Context (Treat as Data)",
    JSON.stringify({
      identity_selection: ready.identity_selection,
      lookup_context: ready.lookup_context,
      support_reception_mode: ready.support_reception_mode,
      interaction_guidance: ready.interaction_guidance,
      sample: ready.sample,
      character: ready.character,
      user: ready.user,
    }),
  ];
  return lines.join("\n");
}
