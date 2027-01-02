import { voiceExamples } from "./drafting";
import { PROFILE, type WorkspaceDraft } from "../profile/workspace_draft";
import type { InterviewSessionState as State, PersonaContractV1 } from "../types/persona_contract";

// WebChat limits individual messages. Preserve Unicode across page boundaries.
const PAGE_UNITS = 7300;

export function page(text: string, requested = 1, command = "diff") {
  // Display host control tokens as text, including in a diff of hand-written
  // files. Keep the preview digest tied to the exact text sent to WebChat.
  text = text.replace(/MEDIA:/gi, token => token.slice(0, -1) + "：").replaceAll("[[", "［［");
  const starts = [0];
  for (let end = PAGE_UNITS; end < text.length; end += PAGE_UNITS) {
    if (text.codePointAt(end - 1)! > 0xffff) end--;
    starts.push(end);
  }
  if (!Number.isSafeInteger(requested) || requested < 1 || requested > starts.length) throw new Error("invalid_page");
  const part = text.slice(starts[requested - 1], starts[requested]);
  if (starts.length === 1) return part;
  const next = requested === starts.length ? 1 : requested + 1;
  const marker = requested + "/" + starts.length;
  return part + "\n" + marker + (command ? " · /persona " + command + " " + next : "");
}

const labels: Record<string, string> = {
  name: "姓名", call_them: "称呼", pronouns: "代词", timezone: "时区", expressiveness: "表达", pacing: "节奏",
  closeness_preference: "亲近", emotional_intensity_tolerance: "情绪强度", first_need_when_distressed: "低落时",
  low: "低", medium: "适中", high: "高", fast: "快", slow: "慢", respectful: "尊重空间", reserved: "克制",
  proactive: "主动", emotion_first: "先安抚", clarity_first: "先理清", mixed: "都需要",
};

function row(heading: string, ...items: (string | undefined)[]) {
  const values = items.filter(Boolean);
  return values.length ? "**" + heading + "**\n- " + values.join("\n- ") : "";
}

export function reviewLabel(review: WorkspaceDraft["review"], english: boolean) {
  if (review === "passed") return english ? "Quality review passed" : "自动审校通过";
  if (review === "disabled") return english ? "Automated review disabled" : "自动审校已关闭";
  return english ? "Automated review pending. Not ready to save." : "自动审校未完成，暂不能生效";
}

/** Only character material. Personal answers and file plans stay in the private source reply. */
export function characterText(state: State, draft: WorkspaceDraft, previous?: PersonaContractV1) {
  const c = state.generated?.candidate;
  if (!c) throw new Error("candidate_required");
  const english = state.interview_language === "en";
  const say = (zh: string, en: string) => english ? en : zh;
  const identity = draft.contract.identity;
  const status = reviewLabel(draft.review, english);
  const changes: string[] = [];
  if (previous && draft.kind === "rebuild") {
    const compare = (label: string, old?: string, next?: string) => {
      if (old !== next) changes.push(label + " " + (old ?? "∅") + " → " + (next ?? "∅"));
    };
    const role = draft.contract.rich;
    compare(say("姓名", "Name"), previous.rich?.display_name, role?.display_name);
    compare(say("年龄", "Age"), previous.rich?.age, role?.age);
    compare("MBTI", previous.rich?.mbti, role?.mbti);
    compare(say("居住地", "Home city"), previous.identity.home_city, identity.home_city);
    compare(say("职业", "Work"), previous.identity.occupation_style, identity.occupation_style);
    compare(say("性格", "Character"), previous.soul.temperament, c.temperament);
  }
  const lines = [
    (draft.kind === "rebuild" ? say("重建草稿", "Rebuild draft") : say("人格草稿", "Persona draft")) + " · " + status,
    [c.emoji, state.persona_name, state.persona_gender === "Male" ? say("男", "Male") : say("女", "Female"),
      state.persona_age, state.persona_mbti, identity.home_city, identity.occupation_style].join(" · "),
    changes.length ? row(say("与原版比较", "Changes from the active persona"), ...changes) : "",
    row(say("印象", "First impression"), c.creature, c.vibe, c.life_stage),
    row(say("说话方式", "Voice"), ...voiceExamples(state.interview_language, c.voice)),
    c.origin.join(english ? " " : ""),
    row(say("相处", "Personality"), c.temperament, c.emotion, c.social, c.thinking),
    row(say("信念", "Values"), ...c.truths),
    row(say("日常", "Day to day"), c.weekday, c.weekend, c.morning, c.afternoon,
      ...c.evening.map(item => item.action), ...c.late_night.map(item => item.action)),
    row(say("住处", "Home"), c.living_style, c.space.layout, ...c.space.details),
    row(say("偏好与习惯", "Preferences and habits"), ...c.preferences, ...c.habits, ...c.commitments),
    row(say("穿着", "Appearance"), c.aesthetic, c.home_outfit.base, c.outing_style, c.exercise_style),
    row(say("习惯去处", "Familiar places"), ...c.zones, ...c.routines, ...c.uncommon_scenes),
    row(say("风格细节", "Style details"), ...c.style, ...c.change, ...c.keep),
    row(say("原则", "Principles"), ...c.directives, ...c.must, ...c.should),
    row(say("边界", "Boundaries"), ...c.avoid),
  ];
  return lines.filter(Boolean).join("\n\n");
}

export function reviewText(state: State, draft: WorkspaceDraft, previous?: PersonaContractV1) {
  const english = state.interview_language === "en";
  const say = (zh: string, en: string) => english ? en : zh;
  const choice = (value: string) => english ? value.replaceAll("_", " ") : labels[value] ?? value;
  const personal = Object.entries(state.user_facts).map(([key, value]) =>
    choice(key) + " " + (value === null ? say("清除", "clear") : Object.hasOwn(labels, key) &&
      !["name", "pronouns", "call_them", "timezone"].includes(key) ? choice(value) : value));
  const kept = draft.retained?.includes("SOUL.md");
  const files = draft.targets.map(t => t.name).sort((a, b) => Number(a === PROFILE) - Number(b === PROFILE));
  const lines = [
    characterText(state, draft, previous),
    row(say("回应和个人资料", "Response and user details"), ...personal,
      state.note ? say("本次备注 ", "Note ") + state.note : undefined,
      say("未指定项保持原样", "Other fields stay unchanged")),
    row(say("将更新", "Will update"), ...files),
    say("保留未涉及的手写内容、头像和已有备注。", "Other custom fields, avatar and prior notes stay intact."),
    kept ? say("保留现有 SOUL.md，原有人物语气会继续生效。", "The existing SOUL.md and its voice will remain.") : "",
    draft.targets.some(t => t.backup) ? say("替换前保留原文件副本。", "Files being replaced will be backed up.") : "",
    say("目前还没写入。可以直接告诉我想改哪里、查看差异，或说用这版。", "Nothing has been saved yet. Ask for changes, inspect the differences or choose this version."),
  ];
  return lines.filter(Boolean).join("\n\n");
}
