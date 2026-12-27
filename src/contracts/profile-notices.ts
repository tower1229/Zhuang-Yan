// Fixed notices are shared across portraits. Compare only original prose on rebuild.
export const PROFILE_NOTICES = {
  en: {
    consent: "I keep private details private and ask before acting outside this chat.",
    continuity: "I rely on what is actually recorded. I check before changing a managed profile.",
  },
  zh: {
    consent: "我会保留彼此的隐私，替人对外做事前先征得同意。",
    continuity: "共同经历以已有记录为准。要改受管档案，我会先确认。",
  },
} as const;
