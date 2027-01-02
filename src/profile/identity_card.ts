import { checkScalar, Edits, parseDocument } from "./managed_document";

// These labels define both the input allowlist and the order of fields on a new card.
export const MANAGED_FIELDS = [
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
export type IdentityKey = IdentityField[0];
export type IdentityManagedFields = Partial<Record<IdentityKey, string>>;

const KEY_BY_LABEL = new Map<string, IdentityKey>(
  MANAGED_FIELDS.map(([key, label]) => [label.toLowerCase(), key]),
);
KEY_BY_LABEL.set("home city", "city");

export function extractIdentityFields(content: string, errors?: string[]): IdentityManagedFields {
  const doc = parseDocument(content, KEY_BY_LABEL, true);
  const values: IdentityManagedFields = {};
  for (const key of doc.duplicates) {
    const message = `IDENTITY.md contains duplicate field: ${key}`;
    if (!errors) throw new Error(message);
    errors.push(message);
  }
  for (const [key, { value }] of doc.fields) if (value && !doc.duplicates.has(key)) values[key] = value;
  return values;
}

/** An absent property means leave the field alone. */
export function patchIdentityManagedFields(text: string, values: IdentityManagedFields): string {
  const doc = parseDocument(text, KEY_BY_LABEL, true);
  const edits = new Edits(text);
  const insert: string[] = [];
  for (const [key, label] of MANAGED_FIELDS) {
    if (!Object.hasOwn(values, key)) continue;
    if (doc.duplicates.has(key)) throw new Error(`IDENTITY.md contains duplicate field: ${key}`);
    const field = doc.fields.get(key);
    const value = values[key] ? checkScalar(values[key]!) : "";
    if (field?.value === value) continue;
    const line = `- ${label}: ${value}`.trimEnd();
    if (field) edits.replace(field.row, line);
    else insert.push(line);
  }
  edits.insert(insert);
  const next = edits.finish();
  const verified = parseDocument(next, KEY_BY_LABEL, true);
  for (const [key] of MANAGED_FIELDS) {
    if (Object.hasOwn(values, key) && (verified.fields.get(key)?.value ?? "") !== (values[key] ?? "").trim()) {
      throw new Error(`Invalid IDENTITY.md projection: ${key}`);
    }
  }
  return next;
}

export const patchIdentityRelocation = patchIdentityManagedFields;
