import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSupportReceptionBlock, SUPPORT_MODE_VALUES, type SupportReceptionMode } from "../contracts/support_reception";
import { readWorkspaceUser } from "../profile/workspace_files";
import type { InterviewSessionState as State } from "../types/persona_contract";
import { lookupMbtiRecommendation, resolvePluginRootDir } from "./mbti_lookup";

type First = SupportReceptionMode["first_need_when_distressed"];
type FollowUp = "closeness_preference" | "pacing" | "expressiveness";
type Field = "first_need_when_distressed" | FollowUp;
type Choices = {
  types: string[];
  names: Record<"Male" | "Female", string[][]>;
  examples: Record<string, [string, string]>;
  questions: Record<Field, Record<"zh" | "en", string[]>>;
  branches: Record<First, FollowUp>;
};

// Shared with the standalone Skill. Only the plugin maps choices to stored values.
const choices: Choices = JSON.parse(readFileSync(
  join(resolvePluginRootDir(), "references", "protocols", "choices.json"), "utf8",
));
type Item = { id: string; label: string };
type Menu = { question: string; title: string; items: Item[] };
const options = (labels: string[]): Item[] => labels.map((label, i) => ({ id: String.fromCharCode(65 + i), label }));
const types = choices.types.map((label, index) => ({ id: String(index + 1), label }));

function preferenceField(state: State): Field {
  const first = state.support_reception_mode.first_need_when_distressed;
  return first ? choices.branches[first] : "first_need_when_distressed";
}

function preview(s: State) {
  const en = s.interview_language === "en";
  const prefs = s.support_reception_mode;
  const first = prefs.first_need_when_distressed;
  const example = first
    ? choices.questions.first_need_when_distressed[s.interview_language][SUPPORT_MODE_VALUES.first_need_when_distressed.indexOf(first) + 1]
    : (en ? "“Hey, I'm " + s.persona_name + ". How's today going?”" : "“嗨，我叫" + s.persona_name + "。今天过得怎么样？”");
  const selected = Object.entries(prefs).map(([key, value]) => {
    const field = key as keyof SupportReceptionMode;
    if (field === "first_need_when_distressed") return;
    if (field === "emotional_intensity_tolerance") return value;
    const index = SUPPORT_MODE_VALUES[field].findIndex(v => v === value);
    return choices.questions[field][s.interview_language][index + 1];
  }).filter(Boolean);
  const gender = en ? s.persona_gender : s.persona_gender === "Female" ? "女" : "男";
  const facts = s.user_facts;
  return [
    [s.persona_name, gender, s.persona_age, s.persona_mbti].join(" · "),
    (en ? "Call you " : "称呼你时用“") + (facts.call_them || (en ? "you" : "你")) + (en ? "" : "”"),
    (en ? "Example · " : "比如会这样接话\n") + example,
    ...selected,
    prefs.closeness_preference === "reserved" && (en ? "No follow-up if you stop." : "你说不想聊时，就不追问。"),
  ].filter(Boolean).join("\n");
}

export function interviewMenu(s: State): Menu | undefined {
  const en = s.interview_language === "en";
  const menu = (question: string, title: string, labels: string[]): Menu => ({ question, title, items: options(labels) });
  switch (s.step) {
    case 0:
      return menu("overwrite", en
        ? "Rewrite SOUL.md, MEMORY.md, USER.md and persona/PERSONA_PROFILE.md? IDENTITY.md keeps Avatar and other external fields."
        : "已有档案。继续会重写 SOUL.md、MEMORY.md、USER.md、persona/PERSONA_PROFILE.md。IDENTITY.md 只更新角色字段，保留 Avatar 等外部资料。",
      en ? ["Continue", "Cancel"] : ["继续", "取消"]);
    case 1:
      return { question: "type", title: en ? "Your MBTI?" : "你的 MBTI 是哪一型？", items: types };
    case 2: {
      const lookup = s.lookup_result;
      if (!lookup) throw new Error("Missing recommendation");
      const title = (en ? "I'd suggest " : "推荐 ") + lookup.recommended + " · " + choices.examples[lookup.human_mbti][en ? 1 : 0];
      return { question: "partner", title, items: [{ id: "A", label: en ? "Use recommendation" : "采用推荐" }, ...types] };
    }
    case 3:
      return menu("gender", en ? "Partner gender?" : "搭档的性别？", en ? ["Male", "Female"] : ["男", "女"]);
    case 4: {
      const batch = choices.names[s.persona_gender!][s.name_batch ?? 0];
      return menu("name", en ? "Choose a name" : "选个名字", [...batch, en ? "More" : "换一组"]);
    }
    case 5:
      if (s.age_group !== undefined) {
        const start = 16 + s.age_group * 12;
        return { question: "age", title: en ? "Choose an age" : "选一个年龄", items:
          Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), label: String(start + i) })) };
      }
      return menu("age_group", en ? "Choose an age or a range" : "选一个年龄，或展开年龄段",
        ["24", "27", "30", "16–27", "28–39", "40–51", "52–63", "64–75", "76–87", "88–99"]);
    case 6: {
      const field = preferenceField(s);
      const [title, ...labels] = choices.questions[field][s.interview_language];
      if (field === "first_need_when_distressed" && s.saved_preferences) labels.push(en ? "Keep existing preferences" : "保留已有偏好");
      return menu(field, title, labels);
    }
    case 7: {
      const labels = en ? ["Use “you”", "Leave unset"] : ["用“你”称呼我", "暂不设置"];
      if (s.existing_targets.includes("USER.md")) labels.push(en ? "Reuse saved name, form of address, pronouns and timezone" : "沿用已有姓名、称呼、代词和时区");
      return menu("address", en ? "How should they address you?" : "平时怎么称呼你？", labels);
    }
    case 8:
      if (s.preview_confirmed) return;
      return menu("preview", preview(s), en ? ["Confirm", "Change preferences", "Change partner", "Change details", "Cancel"]
        : ["确认", "更改相处偏好", "重选搭档", "更改角色资料", "取消"]);
  }
}

export function renderMenu(s: State): string {
  const m = interviewMenu(s);
  if (!m) return "";
  const rows = m.items.map(item => item.id + ". " + item.label);
  const lines = [];
  const columns = m.items.length >= 10 ? 4 : 1;
  for (let i = 0; i < rows.length; i += columns) lines.push(rows.slice(i, i + columns).join("   "));
  return [m.title, ...lines].join("\n");
}

function existingUser(workspaceDir?: string) {
  const user = workspaceDir && readWorkspaceUser(workspaceDir);
  if (!user || user.status !== "ok") return;
  return user.text;
}

function savedFacts(text: string): State["user_facts"] {
  const value = (name: string) => text.match(new RegExp("^- (?:\\*\\*)?" + name + ":(?:\\*\\*)?[ \\t]*(.*)$", "mi"))?.[1]?.trim() || undefined;
  return { name: value("Name"), call_them: value("What to call them"), pronouns: value("Pronouns"), timezone: value("Timezone") };
}

function answerPreferences(s: State, index: number): State {
  const field = preferenceField(s);
  if (field === "first_need_when_distressed" && index === 4) {
    return { ...s, support_reception_mode: { ...s.saved_preferences }, step: 7 };
  }
  const value = SUPPORT_MODE_VALUES[field][index];
  const first = field === "first_need_when_distressed";
  const prefs = first ? {} : s.support_reception_mode;
  return { ...s, support_reception_mode: value ? { ...prefs, [field]: value } : prefs, step: first && value ? 6 : 7 };
}

// No free-form user content is converted into a preference or a persona field.
export function choose(s: State, question: string, answer: string, root: string, workspaceDir?: string): State | "cancel" | undefined {
  const m = interviewMenu(s);
  if (!m || m.question !== question || typeof answer !== "string") return;
  const token = answer.trim().toUpperCase();
  const index = m.items.findIndex(({ id, label }) => token === id || token === label.toUpperCase());
  if (index < 0) return;
  const { label, id } = m.items[index];
  switch (s.step) {
    case 0: {
      if (id !== "A") return "cancel";
      const text = s.existing_targets.includes("USER.md") && existingUser(workspaceDir);
      const saved = text && parseSupportReceptionBlock(text);
      return { ...s, step: 1, overwrite_confirmed: true,
        saved_preferences: saved && saved.diagnostic === "ok" ? saved.preferences : undefined };
    }
    case 1: {
      const lookup = lookupMbtiRecommendation(label, root);
      return { ...s, human_mbti: label, persona_mbti: lookup.recommended, lookup_result: lookup, step: 2 };
    }
    case 2: {
      const picked = id === "A" ? s.lookup_result!.recommended : label;
      return { ...s, persona_mbti: picked, lookup_result: picked === s.lookup_result!.recommended ? s.lookup_result : undefined,
        step: s.persona_age ? 8 : 3 };
    }
    case 3:
      return { ...s, persona_gender: id === "A" ? "Male" : "Female", name_batch: 0, step: 4 };
    case 4:
      if (id === "D") return { ...s, name_batch: ((s.name_batch ?? 0) + 1) % choices.names[s.persona_gender!].length };
      return { ...s, persona_name: label, age_group: undefined, step: 5 };
    case 5:
      if (m.question === "age_group" && index >= 3) return { ...s, age_group: index - 3 };
      return { ...s, persona_age: Number(label), step: s.persona_age ? 8 : 6 };
    case 6:
      return answerPreferences(s, index);
    case 7: {
      const text = id === "C" && existingUser(workspaceDir);
      if (id === "C" && !text) throw new Error("Cannot safely read USER.md");
      const facts = text ? savedFacts(text) : { call_them: id === "A" ? (s.interview_language === "en" ? "you" : "你") : undefined };
      return { ...s, step: 8, user_facts: facts };
    }
    case 8:
      if (id === "E") return "cancel";
      if (id === "A") return { ...s, preview_confirmed: true };
      if (id === "B") return { ...s, step: 6, support_reception_mode: {} };
      if (id === "C") return { ...s, step: 2, lookup_result: lookupMbtiRecommendation(s.human_mbti!, root) };
      return { ...s, step: 3 };
  }
}
