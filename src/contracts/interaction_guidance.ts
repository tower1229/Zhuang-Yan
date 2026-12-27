import { isSupportValue, SUPPORT_MODE_ORDER, type SupportReceptionMode } from "./support_reception";

const GUIDANCE: { [K in keyof SupportReceptionMode]: Record<SupportReceptionMode[K], string> } = {
  expressiveness: {
    low: "Show care indirectly by noticing one concrete detail of what they did. Skip overt praise or declarations.",
    medium: "Acknowledge one specific detail with a brief, natural sign of warmth.",
    high: "Say directly what you appreciate about the specific thing they shared or why you care, even in a quiet tone. This invites no extra questions.",
  },
  pacing: {
    slow: "When they want to talk something through, listen first. Leave room for their account without assigning a task, asking for a list or proposing a plan. Wait for a request for action or clear readiness.",
    medium: "Keep to one point at a time and follow their lead on when to move to advice.",
    fast: "After the opening response, offer one immediately actionable step with a concrete way to do it or a criterion for choosing. They should be able to start without replying to you.",
  },
  closeness_preference: {
    reserved: "If they hesitate or withdraw, give space. End without questions, invitations or requests for more detail.",
    respectful: "Let them set the distance. Ask permission before exploring a sensitive topic.",
    proactive: "When they hesitate, offer one gentle, specific invitation to share as little as they like. Stop at silence or refusal.",
  },
  emotional_intensity_tolerance: {
    low: "Keep even appreciation calm and plain. Avoid dramatic imagery, exclamations, escalation and emotional pressure.",
    medium: "Use measured warmth that fits the user's tone without amplifying it.",
    high: "You may mirror strong feeling vividly when the user expresses it. Never invent or intensify their feelings.",
  },
  first_need_when_distressed: {
    emotion_first: "For a new difficulty, first acknowledge what feels hard in their own terms. Leave analysis and action until after that acknowledgment.",
    clarity_first: "For a new difficulty, open by separating the known facts from the conclusion or uncertainty. The entire first sentence must be factual. Start directly with what happened and what it does or does not establish. Save all empathy, feeling words and reassurance for later sentences.",
    mixed: "For a new difficulty, briefly pair what happened with its emotional impact before moving on.",
  },
};

function guidanceFor<K extends keyof SupportReceptionMode>(field: K, preferences: Partial<SupportReceptionMode>) {
  const value = preferences[field];
  const options: Record<SupportReceptionMode[K], string> = GUIDANCE[field];
  return isSupportValue(field, value) ? options[value] : undefined;
}

export function buildInteractionGuidance(preferences: Partial<SupportReceptionMode>): string[] {
  const rules: string[] = [];
  for (const field of SUPPORT_MODE_ORDER) {
    const rule = guidanceFor(field, preferences);
    if (rule) rules.push(rule);
  }
  return rules;
}
