// These labels define both the input allowlist and the order of fields on a new card.
const MANAGED_FIELDS = [
  ["name", "Name"],
  ["creature", "Creature"],
  ["vibe", "Vibe"],
  ["emoji", "Emoji"],
  ["age", "Age"],
  ["gender", "Gender"],
  ["city", "City"],
  ["homeCountry", "Home Country"],
  ["homeTimezone", "Home Timezone"],
  ["language", "Language"],
  ["mbti", "MBTI"],
] as const;

type IdentityField = (typeof MANAGED_FIELDS)[number];
type IdentityKey = IdentityField[0];
export type IdentityManagedFields = Partial<Record<IdentityKey, string>>;

const KEY_BY_LABEL = new Map<string, IdentityKey>(
  MANAGED_FIELDS.map(([key, label]) => [label.toLowerCase(), key]),
);
KEY_BY_LABEL.set("home city", "city");

function parseIdentityLine(line: string): { key: IdentityKey; value: string } | null {
  const match = line
    .trim()
    .match(/^(?:[-*]\s*)?(?:\*{1,2})?([A-Za-z][A-Za-z0-9_ ]*?)\*{0,2}:\*{0,2}\s*(.*)$/);
  if (!match) return null;
  const key = KEY_BY_LABEL.get(match[1].trim().toLowerCase());
  return key ? { key, value: match[2].trim() } : null;
}

export function extractIdentityFields(content: string, errors?: string[]): IdentityManagedFields {
  const fields: IdentityManagedFields = {};
  const seen = new Set<IdentityKey>();
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseIdentityLine(line);
    if (!parsed) continue;
    const { key, value } = parsed;
    if (seen.has(key)) errors?.push(`IDENTITY.md contains duplicate field: ${key}`);
    seen.add(key);
    if (value) fields[key] = value;
  }
  return fields;
}

/** Only replace known fields. Preserve third-party lines, whitespace and line endings verbatim. */
function patchFields(
  content: string,
  fields: readonly IdentityField[],
  values: IdentityManagedFields,
  removeLegacyHeading = false,
): string {
  const updates = new Map<IdentityKey, string>();
  for (const [key, label] of fields) {
    const value = values[key] ?? "";
    // Also protect projections of receipts or relocations retained before input validation.
    if (/[\r\n]/.test(value)) throw new Error(`Invalid multiline identity field: ${key}`);
    updates.set(key, `- ${label}: ${value.trim()}`.trimEnd());
  }
  const seen = new Set<IdentityKey>();
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines: string[] = [];
  let skipNextBlankAfterHeading = false;
  for (const line of content.split(/(?<=\n)/)) {
    if (removeLegacyHeading && /^# (IDENTITY\.md - Who Am I\?|USER\.md - About Your Human)$/u.test(line.trim())) {
      skipNextBlankAfterHeading = true;
      continue;
    }
    if (skipNextBlankAfterHeading) {
      skipNextBlankAfterHeading = false;
      if (line.trim() === "") continue;
    }
    const key = parseIdentityLine(line)?.key;
    if (!key || !updates.has(key)) {
      lines.push(line);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(updates.get(key) + (line.match(/\r?\n$/)?.[0] ?? ""));
  }
  if (removeLegacyHeading) {
    while (lines.length > 0 && lines[0].trim() === "") {
      lines.shift();
    }
  }
  const current = lines.join("");
  const missing = fields.filter(([key]) => !seen.has(key));
  if (!missing.length) return current;
  const separator = current && !current.endsWith("\n") ? eol : "";
  return current + separator + missing.map(([key]) => updates.get(key)).join(eol) + eol;
}

export function patchIdentityManagedFields(
  existingContent: string,
  nextFields: IdentityManagedFields,
): string {
  return patchFields(existingContent, MANAGED_FIELDS, nextFields, true);
}

export function patchIdentityRelocation(
  existingContent: string,
  relocation: { city: string; homeCountry?: string; homeTimezone?: string },
): string {
  const fields = MANAGED_FIELDS.filter(([key]) =>
    key === "city" || (key === "homeCountry" && relocation.homeCountry) ||
    (key === "homeTimezone" && relocation.homeTimezone),
  );
  return patchFields(existingContent, fields, relocation);
}
