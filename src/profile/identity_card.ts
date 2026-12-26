export interface IdentityManagedFields {
  name?: string;
  creature?: string;
  vibe?: string;
  emoji?: string;
  avatar?: string;
  age?: string;
  gender?: string;
  city?: string;
  homeCountry?: string;
  homeTimezone?: string;
  language?: string;
  mbti?: string;
}

const CARD_FIELDS: readonly [keyof IdentityManagedFields, string][] = [
  ["name", "- Name:"],
  ["creature", "- Creature:"],
  ["vibe", "- Vibe:"],
  ["emoji", "- Emoji:"],
  ["avatar", "- Avatar:"],
];

const BASIC_INFO_FIELDS: readonly [keyof IdentityManagedFields, string][] = [
  ["age", "- Age:"],
  ["gender", "- Gender:"],
  ["city", "- City:"],
  ["homeCountry", "- Home Country:"],
  ["homeTimezone", "- Home Timezone:"],
  ["language", "- Language:"],
  ["mbti", "- MBTI:"],
];

const ALL_FIELD_LABELS = new Map<string, keyof IdentityManagedFields>([
  ["name", "name"],
  ["creature", "creature"],
  ["vibe", "vibe"],
  ["emoji", "emoji"],
  ["avatar", "avatar"],
  ["age", "age"],
  ["gender", "gender"],
  ["city", "city"],
  ["home city", "city"],
  ["home country", "homeCountry"],
  ["home timezone", "homeTimezone"],
  ["language", "language"],
  ["mbti", "mbti"],
]);

function parseIdentityLine(line: string): { key: string; value: string } | null {
  const match = line
    .trim()
    .match(/^(?:[-*]\s*)?(?:\*{1,2})?([A-Za-z][A-Za-z0-9_ ]*?)\*{0,2}:\*{0,2}\s*(.*)$/);
  if (!match) return null;
  return {
    key: match[1].trim().toLowerCase(),
    value: match[2].trim(),
  };
}

export function extractIdentityFields(content: string): IdentityManagedFields {
  const fields: IdentityManagedFields = {};
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseIdentityLine(line);
    if (!parsed) continue;
    const mapped = ALL_FIELD_LABELS.get(parsed.key);
    if (mapped && parsed.value) {
      fields[mapped] = parsed.value;
    }
  }
  return fields;
}

function isManagedFieldLine(line: string): boolean {
  const parsed = parseIdentityLine(line);
  if (!parsed) return false;
  return ALL_FIELD_LABELS.has(parsed.key);
}

function isLegacyWrapperLine(line: string): boolean {
  return /^# (IDENTITY\.md - Who Am I\?|USER\.md - About Your Human)$/u.test(line.trim());
}

/**
 * Surgically updates managed IDENTITY.md fields during initialization or rebuild.
 * CRITICAL v2.0 guarantee:
 * - Preserves existing `Avatar:` when `nextFields.avatar` is omitted/empty (so Stella-Selfie avatars survive).
 * - Preserves all third-party/manual lines (e.g., `AvatarsDir:`, `AvatarsURLs:`, custom notes).
 * - Never carries over stale `Creature` / `Vibe` / `Emoji` / other managed fields from an old persona.
 */
export function patchIdentityManagedFields(
  existingContent: string,
  nextFields: IdentityManagedFields,
): string {
  const existingFields = extractIdentityFields(existingContent);
  const merged: IdentityManagedFields = {
    ...nextFields,
    avatar:
      nextFields.avatar && nextFields.avatar.trim()
        ? nextFields.avatar.trim()
        : existingFields.avatar ?? "",
  };

  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const canonicalCard = CARD_FIELDS.map(([key, prefix]) =>
    `${prefix} ${merged[key] ?? ""}`.trimEnd(),
  );
  const canonicalBasicInfo = BASIC_INFO_FIELDS.map(([key, prefix]) =>
    `${prefix} ${merged[key] ?? ""}`.trimEnd(),
  );
  const canonicalBlock = [...canonicalCard, "", ...canonicalBasicInfo];

  let insertAt = 0;
  let foundManagedBlock = false;
  const remainingLines: string[] = [];

  for (const line of lines) {
    if (isLegacyWrapperLine(line)) continue;
    if (isManagedFieldLine(line)) {
      if (!foundManagedBlock) {
        insertAt = remainingLines.length;
        foundManagedBlock = true;
      }
      continue;
    }
    remainingLines.push(line);
  }

  const resultLines = foundManagedBlock
    ? [
        ...remainingLines.slice(0, insertAt),
        ...canonicalBlock,
        ...remainingLines.slice(insertAt),
      ]
    : [
        ...canonicalBlock,
        ...(remainingLines.some((l) => l.trim().length > 0) ? ["", ...remainingLines] : []),
      ];

  return resultLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n*$/u, "\n");
}

/**
 * Minimal relocation patch for IDENTITY.md:
 * Updates ONLY City (and optionally Home Country / Home Timezone) in place.
 * Never touches Avatar:, AvatarsDir:, AvatarsURLs:, or any other user/plugin lines.
 */
export function patchIdentityRelocation(
  existingContent: string,
  relocation: { city: string; homeCountry?: string; homeTimezone?: string },
): string {
  const lines = existingContent.split(/\r?\n/);
  let updatedCity = false;
  let updatedCountry = false;
  let updatedTimezone = false;

  const nextLines = lines.map((line) => {
    const parsed = parseIdentityLine(line);
    if (!parsed) return line;
    if (parsed.key === "city" || parsed.key === "home city") {
      updatedCity = true;
      return `- City: ${relocation.city.trim()}`;
    }
    if (relocation.homeCountry && parsed.key === "home country") {
      updatedCountry = true;
      return `- Home Country: ${relocation.homeCountry.trim()}`;
    }
    if (relocation.homeTimezone && parsed.key === "home timezone") {
      updatedTimezone = true;
      return `- Home Timezone: ${relocation.homeTimezone.trim()}`;
    }
    return line;
  });

  if (!updatedCity) {
    nextLines.push(`- City: ${relocation.city.trim()}`);
  }
  if (relocation.homeCountry && !updatedCountry) {
    nextLines.push(`- Home Country: ${relocation.homeCountry.trim()}`);
  }
  if (relocation.homeTimezone && !updatedTimezone) {
    nextLines.push(`- Home Timezone: ${relocation.homeTimezone.trim()}`);
  }

  return nextLines.join("\n").replace(/\n*$/u, "\n");
}
