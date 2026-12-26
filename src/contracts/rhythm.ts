import { isPlainRecord } from "../lib/guards";
import { RHYTHM_ACTIVITY_KEYS } from "../plugin_metadata";
import type {
  RhythmWindowRange,
  WorldRhythmConstraints,
  WorldRhythmConstraintValue,
} from "../types/persona_contract";

const RANGE_KEYS = new Set(["start", "end"]);
const RANGE_LIST_KEYS = new Set(["ranges"]);
const LOCAL_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function hasOnlyKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(obj).every((key) => allowed.has(key));
}

function isValidLocalTime(value: unknown): value is string {
  return typeof value === "string" && LOCAL_TIME_RE.test(value);
}

function isValidRhythmRange(value: unknown): value is RhythmWindowRange {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, RANGE_KEYS)) return false;
  return (
    isValidLocalTime(value.start) &&
    isValidLocalTime(value.end) &&
    value.start !== value.end
  );
}

function normalizeRhythmEntry(value: unknown): WorldRhythmConstraintValue | null {
  if (isValidRhythmRange(value)) {
    return { start: value.start, end: value.end };
  }
  const ranges = isPlainRecord(value) && hasOnlyKeys(value, RANGE_LIST_KEYS) ? value.ranges : value;
  if (Array.isArray(ranges) && ranges.length >= 1 && ranges.length <= 3) {
    const normalized: RhythmWindowRange[] = [];
    for (const item of ranges) {
      if (!isValidRhythmRange(item)) return null;
      normalized.push({ start: item.start, end: item.end });
    }
    return normalized.length === 1 ? normalized[0] : { ranges: normalized };
  }
  return null;
}

export function validateWorldRhythmConstraints(
  value: unknown,
): { ok: true; normalized: WorldRhythmConstraints } | { ok: false; reason: string } {
  if (!isPlainRecord(value)) {
    return { ok: false, reason: "world_rhythm_constraints must be a non-empty object" };
  }
  const keys = Object.keys(value);
  if (keys.length === 0) {
    return { ok: false, reason: "world_rhythm_constraints must specify at least one activity window" };
  }
  const normalized: WorldRhythmConstraints = {};
  for (const key of keys) {
    const activity = RHYTHM_ACTIVITY_KEYS.find((name) => name === key);
    if (!activity) {
      return {
        ok: false,
        reason: `unsupported rhythm activity key "${key}"; allowed: ${RHYTHM_ACTIVITY_KEYS.join(", ")}`,
      };
    }
    const entry = normalizeRhythmEntry(value[key]);
    if (!entry) {
      return {
        ok: false,
        reason: `invalid time window for rhythm activity "${key}"; expected HH:MM start/end with start !== end (1-3 ranges)`,
      };
    }
    normalized[activity] = entry;
  }
  return { ok: true, normalized };
}
