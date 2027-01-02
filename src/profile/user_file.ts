import {
  MAX_USER_MD_BYTES, SUPPORT_MODE_ORDER, isSupportValue, scanSupport,
  type SupportReceptionMode,
} from "../contracts/support_reception";
import { checkScalar, Edits, parseDocument } from "./managed_document";

export const USER_SCALARS = [
  ["name", "Name"],
  ["call_them", "What to call them"],
  ["pronouns", "Pronouns"],
  ["timezone", "Timezone"],
] as const;

export type ScalarKey = (typeof USER_SCALARS)[number][0];
export type UserKey = ScalarKey | keyof SupportReceptionMode;
export type UserFields = Partial<Record<UserKey, string | null>>;
export interface UserUpdate {
  fields: UserFields;
  append?: { value: string; before: number; expected: number };
}
const labels = new Map<string, ScalarKey | "notes" | "support">([
  ...USER_SCALARS.map(([key, label]) => [label.toLowerCase(), key] as const),
  ["notes", "notes"], ["support reception mode", "support"],
]);

export function inspectUser(text: string) {
  const doc = parseDocument(text, labels);
  const { spans, result } = scanSupport(doc.lines);
  const header = spans.get("$header")?.[0];
  const notes = doc.fields.get("notes");
  const notesAt = notes ? doc.lines.indexOf(notes.row) : -1;
  const items = notes?.value ? [notes.value] : [];
  for (let i = notesAt + 1; notes && i < doc.lines.length; i++) {
    const m = /^[ \t]+(?:[-*][ \t]+)?(\S.*)$/.exec(doc.lines[i].visible);
    if (!m) break;
    items.push(m[1].trim());
  }
  const fields: UserFields = { ...result.preferences };
  for (const [key] of USER_SCALARS) {
    const field = doc.fields.get(key);
    if (field && !doc.duplicates.has(key)) fields[key] = field.value || null;
  }
  function assertWritable(key: UserKey | "notes") {
    if (key === "notes" || USER_SCALARS.some(([name]) => name === key)) {
      if (doc.duplicates.has(key as ScalarKey | "notes")) throw new Error(`Duplicate USER.md field: ${key}`);
    } else if (doc.duplicates.has("support") || doc.fields.has("support") !== !!header ||
        ["invalid_version", "multiple_blocks"].includes(result.diagnostic) ||
        (spans.get(key)?.length ?? 0) > 1 || (spans.has(key) && !fields[key])) {
      throw new Error(`Ambiguous USER.md preference: ${key}`);
    }
  }
  return {
    doc, fields, spans, header, notes, items, assertWritable,
    count(value: string) {
      assertWritable("notes");
      return items.filter((item) => item === value).length;
    },
  };
}

/** Owner-only preview. Do not expose existing preferences, names or notes to the interview tool. */
export function preferencePreview(text: string, changes: UserFields, english: boolean) {
  const view = inspectUser(text);
  const rows = SUPPORT_MODE_ORDER.map((key) => {
    try { view.assertWritable(key); }
    catch { return key + (english ? " · ambiguous, inspect USER.md" : " · 无法区分，请核对 USER.md"); }
    const old = view.fields[key] ?? "∅";
    const value = changes[key];
    if (value === undefined) return key + " · " + old + (english ? " (keep)" : "（保留）");
    return key + " · " + old + " → " + (value ?? "∅");
  });
  rows.push(english ? "To clear one field use /persona clear FIELD. Skipping keeps every other value." :
    "清除单项请用 /persona clear FIELD。跳过会保留其余原值。");
  return rows.join("\n");
}

export function planUserUpdate(
  text: string, fields: UserFields, note?: string, allowDuplicate = false,
): UserUpdate {
  const view = inspectUser(text);
  const update: UserUpdate = { fields: { ...fields } };
  for (const key of Object.keys(fields) as UserKey[]) view.assertWritable(key);
  if (note) {
    const value = checkScalar(note);
    const before = view.count(value);
    update.append = { value, before, expected: !before || allowDuplicate ? before + 1 : before };
  }
  return update;
}

export function userEvidence(text: string, update: UserUpdate) {
  const view = inspectUser(text);
  const fields: UserFields = {};
  for (const key of Object.keys(update.fields).sort() as UserKey[]) {
    view.assertWritable(key);
    if (Object.hasOwn(view.fields, key)) fields[key] = view.fields[key];
  }
  return { fields, count: update.append && view.count(update.append.value) };
}

export function patchUser(text: string, update: UserUpdate): string {
  const { fields, append } = update;
  const view = inspectUser(text);
  const edits = new Edits(text);
  const insert: string[] = [];
  const children: string[] = [];
  for (const [key, label] of USER_SCALARS) {
    const value = fields[key];
    if (value === undefined) continue;
    view.assertWritable(key);
    const found = view.doc.fields.get(key);
    if ((found?.value || null) === value) continue;
    const line = `- ${label}: ${value === null ? "" : checkScalar(value)}`.trimEnd();
    if (found) edits.replace(found.row, line);
    else insert.push(line);
  }
  for (const key of SUPPORT_MODE_ORDER) {
    const value = fields[key];
    if (value === undefined) continue;
    view.assertWritable(key);
    const row = view.spans.get(key)?.[0];
    if (value === null) {
      if (row) edits.replace(row, null);
    } else {
      if (!isSupportValue(key, value)) throw new Error(`Unknown preference: ${key}`);
      if (view.fields[key] === value) continue;
      const line = `  - ${key}: ${value}`;
      if (row) edits.replace(row, line);
      else children.push(line);
    }
  }
  if (children.length) {
    if (view.header) edits.insert(children, view.header);
    else insert.push("- Support reception mode:", ...children);
  }
  if (append) {
    const count = view.count(append.value);
    if (count !== append.expected) {
      if (count !== append.before || count + 1 !== append.expected) throw new Error("Notes changed");
      const line = `  - ${checkScalar(append.value)}`;
      if (view.notes) edits.insert([line], view.notes.row);
      else insert.push("- Notes:", line);
    }
  }
  edits.insert(insert);
  const next = edits.finish();
  if (Buffer.byteLength(next, "utf8") > MAX_USER_MD_BYTES) throw new Error("USER.md exceeds 256 KiB");
  const result = userEvidence(next, update);
  for (const key of Object.keys(fields) as UserKey[]) {
    if ((result.fields[key] ?? null) !== fields[key]) throw new Error(`USER.md projection failed: ${key}`);
  }
  if (append && result.count !== append.expected) throw new Error("Notes were not preserved");
  return next;
}

/** Only for validating the digests stored by an approved v2 write. */
export function extractUserManagedDigestInput(text: string): string {
  const { doc, header } = inspectUser(text);
  const scalars: UserFields = {};
  for (const [key, field] of doc.fields) {
    if (key !== "notes" && key !== "support" && field.value) scalars[key] = field.value;
  }
  const support = header ? [header.raw.trimEnd()] : null;
  for (let i = header ? doc.lines.indexOf(header) + 1 : doc.lines.length; i < doc.lines.length; i++) {
    if (!/^[ \t]+\S/.test(doc.lines[i].visible)) break;
    support?.push(doc.lines[i].raw.trimEnd());
  }
  return JSON.stringify({ scalars, support_reception_mode: support });
}
