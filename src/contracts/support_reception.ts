// Object insertion order is the interview order and the tool schema's field order.
export const SUPPORT_MODE_VALUES = {
  expressiveness: ["low", "medium", "high"],
  pacing: ["slow", "medium", "fast"],
  closeness_preference: ["reserved", "respectful", "proactive"],
  emotional_intensity_tolerance: ["low", "medium", "high"],
  first_need_when_distressed: ["emotion_first", "clarity_first", "mixed"],
} as const;

export type SupportReceptionMode = {
  [K in keyof typeof SUPPORT_MODE_VALUES]: (typeof SUPPORT_MODE_VALUES)[K][number];
};

export const SUPPORT_MODE_ORDER = Object.keys(SUPPORT_MODE_VALUES) as (keyof SupportReceptionMode)[];

export function isSupportValue<K extends keyof SupportReceptionMode>(
  field: K,
  value: unknown,
): value is SupportReceptionMode[K] {
  return SUPPORT_MODE_VALUES[field].some((option) => option === value);
}

export function parseClosenessPreference(value: unknown): SupportReceptionMode["closeness_preference"] | undefined {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  return isSupportValue("closeness_preference", normalized) ? normalized : undefined;
}

export function nextMissingSupportField(
  mode: Partial<SupportReceptionMode>,
): keyof SupportReceptionMode | null {
  for (const field of SUPPORT_MODE_ORDER) {
    if (!mode[field]) return field;
  }
  return null;
}
