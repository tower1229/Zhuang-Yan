import { nextMissingSupportField, SUPPORT_MODE_VALUES } from "../contracts/support_reception";
import type { InterviewSessionState as State } from "../types/persona_contract";

export function interviewNotice(english: boolean) {
  return english
    ? "OpenClaw chat and background models may receive your interview history. You can skip optional personal details."
    : "OpenClaw 主会话和后台模型可能读取访谈记录。个人资料可留空。";
}

export function nextStep(state: State) {
  const step = state.step;
  const language = state.interview_language;
  const field = nextMissingSupportField(state.user_facts);
  const prompts = language === "zh" ? [
    "已有资料将保留，继续访谈即可。",
    "你的 MBTI 是什么？",
    "希望角色的性别是什么？",
    "你可以接受推荐或另选人物类型，也可以直接选名字。",
    "想给这个角色取什么名字？",
    "这个人几岁？可以选 16 至 99 岁。",
    "你希望怎样被回应？可以逐项回答或一次填完五项。",
    "希望我怎么称呼你？姓名、称呼、代词、时区和关于你本人的备注都可选。" + interviewNotice(false),
    "访谈已完成。请审阅人格草稿，可以修改、重抽或采纳。",
  ] : [
    "Existing files stay in place during the interview.",
    "What is your MBTI type?", "Which gender would you like for the character?",
    "Use the suggested type or pick another. You may also choose a name now.",
    "What is the person's name?", "How old are they, from 16 to 99?",
    "How do you like to be answered? You can choose one preference at a time or all five.",
    "You may share a name, form of address, pronouns, timezone or a note about yourself. " + interviewNotice(true),
    "Review the draft. You can edit it, redraw or adopt this version.",
  ];
  return {
    step, language, mode: state.mode, next: prompts[step],
    ...(state.requested_city && { city: state.requested_city.home_city }),
    ...(state.occupation && { occupation: state.occupation }),
    ...(state.character_details && { character_details: state.character_details }),
    ...(step === 3 && { recommendation: state.persona_mbti }),
    ...(step === 4 && state.rejected_names?.length && { rejected_names: state.rejected_names }),
    ...(step === 6 && field && { field, choices: SUPPORT_MODE_VALUES[field] }),
    ...(step === 8 && state.synthesis && { generation: state.synthesis.status, review: state.generated?.review,
      reason: state.synthesis.reason, hasDraft: Boolean(state.draft) }),
  };
}

export function greeting(state: State, includeQuestion = true) {
  const reminder = state.interview_language === "zh"
    ? "这次只更新人格资料。旧对话、记忆和已有生活记录会保留，可能影响新角色。完成后新开会话可减少旧对话的影响，已有记忆和生活记录仍可能生效。"
    : "Only persona files will change. Old conversations, memories and life records may still influence the character. Starting a new chat reduces the influence of earlier messages.";
  return [reminder, interviewNotice(state.interview_language === "en"), state.existing_targets.join(", "), includeQuestion && nextStep(state).next].filter(Boolean).join("\n");
}
