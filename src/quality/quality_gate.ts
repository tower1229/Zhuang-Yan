import { isPlainRecord } from "../lib/guards";
import { checkScalar } from "../profile/managed_document";

// The generator and the validator use exactly the same closed shape.
const activity = { setting: "home_indoor | outdoor | elsewhere", action: "text" } as const;
export const shape = {
  creature: "text", vibe: "text", emoji: "text",
  origin: [3, 5], directives: [3, 5], truths: [4, 6],
  voice: { curious_or_sparked: "text", gentle_disagreement: "text", tired_or_off_duty: "text" },
  occupation: "text", life_stage: "text", living_style: "text", zones: [1, 4], routines: [1, 4],
  temperament: "text", emotion: "text", social: "text", thinking: "text", aesthetic: "text",
  habits: [1, 4], preferences: [1, 4], commitments: [0, 3],
  weekday: "text", weekend: "text", morning: "text", afternoon: "text",
  evening: [1, 4, activity], late_night: [1, 4, activity],
  space: { layout: "text", details: [1, 5] },
  home_outfit: { base: "text", optional_layer: "optional" },
  outing_style: "text", exercise_style: "text", change: [1, 3], keep: [1, 3], style: [1, 3],
  uncommon_scenes: [0, 3], must: [1, 3], should: [1, 3], avoid: [1, 3],
} as const;

type ShapeValue<T> =
  T extends "text" ? string :
  T extends "optional" ? string | null :
  T extends string ? "home_indoor" | "outdoor" | "elsewhere" :
  T extends readonly [number, number, infer U] ? ShapeValue<U>[] :
  T extends readonly [number, number] ? string[] :
  { -readonly [P in keyof T]: ShapeValue<T[P]> };
export type PersonaCandidate = ShapeValue<typeof shape>;

export class InvalidCandidate extends Error {
  constructor(readonly field: string) { super("Invalid creative field: " + field); }
}

function check(rule: unknown, value: unknown, path: string) {
  const invalid = () => { throw new InvalidCandidate(path); };
  if (typeof rule === "string") {
    if (rule === "optional" && (value === null || value === undefined)) return;
    if (typeof value !== "string" || value.length > 480 || value !== value.trim() ||
        /<\||\|>|<ctrl\d+>|[\u202a-\u202e\u2066-\u2069]|PERSONA-SKILL:/iu.test(value)) return invalid();
    try { checkScalar(value); } catch { invalid(); }
    if (rule.includes("|") && !rule.split(" | ").includes(value)) invalid();
    return;
  }
  if (Array.isArray(rule)) {
    if (!Array.isArray(value) || value.length < rule[0] || value.length > rule[1]) return invalid();
    for (const item of value) check(rule[2] ?? "text", item, path);
    return;
  }
  if (!isPlainRecord(rule) || !isPlainRecord(value) ||
      Object.keys(value).some((key) => !Object.hasOwn(rule, key))) return invalid();
  for (const [key, subrule] of Object.entries(rule)) check(subrule, value[key], key);
}

/** Some transports wrap the entire JSON reply. Never extract a fragment from prose. */
export function modelObject(text: string) {
  const body = text.trim();
  let json = body;
  if (body.startsWith("```")) {
    const lines = body.split(/\r?\n/);
    const label = lines.shift()?.trimEnd().toLowerCase();
    if ((label !== "```json" && label !== "```") || lines.pop() !== "```") throw new Error("Invalid JSON envelope");
    json = lines.join("\n");
  }
  const value: unknown = JSON.parse(json);
  if (!isPlainRecord(value)) throw new Error("Object required");
  return value;
}

export function parseCandidate(text: string): PersonaCandidate {
  if (!text || Buffer.byteLength(text) > 32_768) throw new InvalidCandidate("root");
  let raw: unknown;
  try { raw = modelObject(text); } catch { throw new InvalidCandidate("root"); }
  check(shape, raw, "root");
  const candidate = raw as PersonaCandidate;
  candidate.home_outfit.optional_layer ??= null;
  for (const key of ["evening", "late_night"] as const) {
    if (!candidate[key].some((entry) => entry.setting === "home_indoor")) throw new InvalidCandidate(key);
  }
  return candidate;
}
