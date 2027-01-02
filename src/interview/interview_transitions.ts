import { isSupportValue, nextMissingSupportField, SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import { checkScalar } from "../profile/managed_document";
import { isPlainRecord } from "../lib/guards";
import { inspectUser, USER_SCALARS, type UserKey } from "../profile/user_file";
import { lookupCity, hasRegion } from "../sampling/cities";
import { resolveAgeBand } from "../sampling/persona_sample";
import type { InterviewSessionState as State, InterviewStep } from "../types/persona_contract";
import { isValidMbtiCode, lookupMbtiRecommendation } from "./mbti_lookup";

export const ANSWERS = {
  set_human_mbti: ["human_mbti"], set_gender: ["gender"], set_partner_mbti: ["partner_mbti"],
  set_name: ["persona_name", "rejected_names"], set_age: ["persona_age"],
  set_support_mode: ["support_field", "support_value", "preferences"],
  set_user_facts: ["name", "call_them", "pronouns", "timezone", "notes"],
} as const;
export const USER_KEYS: UserKey[] = [...USER_SCALARS.map(([key]) => key), ...SUPPORT_MODE_ORDER];

export function initOptions(tokens: string[]) {
  const language = tokens.includes("--en") ? "en" : "zh";
  const options: Pick<State, "interview_language" | "mode" | "city_pool" | "requested_city"> = {
    interview_language: language, mode: "init",
  };
  const seen = new Set<string>();
  while (tokens.length) {
    const flag = tokens.shift()!;
    if (seen.has(flag)) throw new Error("Duplicate option");
    seen.add(flag);
    if (flag === "--en") continue;
    if (flag === "--rebuild") { options.mode = "rebuild"; continue; }
    if (options.city_pool || options.requested_city) throw new Error("Choose one city source");
    if (flag === "--global") options.city_pool = "global";
    else if (flag === "--region") {
      const region = tokens.shift()?.toUpperCase();
      if (!region || !hasRegion(region)) throw new Error("Unknown region");
      options.city_pool = region;
    } else if (flag === "--city") {
      const parts: string[] = [];
      while (tokens.length && !tokens[0].startsWith("--")) parts.push(tokens.shift()!);
      const query = parts.join(" ");
      if (!/^[a-z]{2}\//i.test(query)) throw new Error("Use CC/City");
      options.requested_city = lookupCity(query, language);
      if (!options.requested_city) throw new Error("Unknown or ambiguous city. Use CC/Area/City");
    } else throw new Error("Unknown option");
  }
  return options;
}

function scalar(raw: unknown, limit = 80) {
  if (typeof raw !== "string" || raw.length > limit || /<\||\|>|<ctrl\d+>/iu.test(raw)) throw new Error("Invalid answer");
  return checkScalar(raw);
}

function mbti(value: unknown) {
  const result = scalar(value).toUpperCase();
  if (!isValidMbtiCode(result)) throw new Error("Expected a four-letter type");
  return result;
}

function preferenceValues(raw: Record<string, unknown>) {
  const { support_field: key, support_value: value } = raw;
  let values = raw.preferences;
  if (key !== undefined || value !== undefined) {
    if (typeof key !== "string" || values !== undefined) throw new Error("invalid_answer");
    values = { [key]: value };
  }
  if (!isPlainRecord(values) || !Object.keys(values).length) throw new Error("invalid_answer");
  for (const [name, selection] of Object.entries(values)) {
    const field = SUPPORT_MODE_ORDER.find(item => item === name);
    if (!field || !isSupportValue(field, selection)) throw new Error("invalid_answer");
  }
  return values;
}

export function allPreferences(state: State) {
  return !!state.compatibilitySkip || !nextMissingSupportField(state.user_facts);
}

/** Revisions resume at the first unanswered question, including before a draft exists. */
function nextQuestion(state: State): InterviewStep {
  if (!state.human_mbti || !isValidMbtiCode(state.human_mbti)) return 1;
  if (state.persona_gender !== "Male" && state.persona_gender !== "Female") return 2;
  if (!state.persona_mbti || !isValidMbtiCode(state.persona_mbti) || (!state.partnerChosen && !state.persona_name)) return 3;
  if (!state.persona_name?.trim()) return 4;
  const age = state.persona_age;
  if (!age || !Number.isInteger(age) || age < 16 || age > 99) return 5;
  if (!allPreferences(state) || SUPPORT_MODE_ORDER.some(key => {
    const value = state.user_facts[key];
    return value != null && !isSupportValue(key, value);
  })) return 6;
  return state.factsReviewed === true ? 8 : 7;
}

export function complete(state: State) {
  return nextQuestion(state) === 8;
}

export function changed(current: State, creative: boolean): State {
  const state = structuredClone(current);
  state.answers_revision++;
  delete state.presented;
  delete state.lastAnswer;
  if (creative || state.synthesis?.status !== "completed") delete state.synthesis;
  delete state.draft;
  if (creative) {
    delete state.generated;
    delete state.input_digest;
    delete state.sample;
  }
  return state;
}

export function jump(current: State, step: number): State {
  if (!Number.isInteger(step) || step < 1 || step > 7 || !current.step ||
      (step > current.step && !complete(current))) throw new Error("Cannot skip unanswered steps");
  const state = changed(current, false);
  state.step = step as InterviewStep;
  return state;
}

export function chooseUserField(current: State, key: UserKey, source?: string) {
  if (!USER_KEYS.includes(key) || current.step < 6) throw new Error("Invalid field");
  const state = changed(current, false);
  const view = source !== undefined ? inspectUser(source) : undefined;
  view?.assertWritable(key);
  const value = view?.fields[key];
  if (view && !value) throw new Error("No value to reuse");
  if (value) state.reused[key] = value;
  else delete state.reused[key];
  state.user_facts[key] = value ?? null;
  if (state.step === 6) state.step = nextQuestion(state);
  return state;
}

/** Validate one answer, without reading files or invoking models. */
export function answer(current: State, raw: Record<string, unknown>): State {
  try {
    return applyAnswer(current, raw);
  } catch (cause) {
    // Keep validation details local. They can include the owner's private data.
    throw new Error("invalid_answer", { cause });
  }
}

function applyAnswer(current: State, raw: Record<string, unknown>): State {
  const action = raw.action as keyof typeof ANSWERS;
  if (typeof action !== "string" || !Object.hasOwn(ANSWERS, action) ||
      Object.keys(raw).some((key) => key !== "action" && !(ANSWERS[action] as readonly string[]).includes(key))) {
    throw new Error("Unrecognized answer");
  }
  const requireStep = (...steps: number[]) => {
    if (!steps.includes(current.step)) throw new Error("Unexpected step");
  };
  const state = changed(current, false);
  switch (action) {
    case "set_human_mbti":
      requireStep(1);
      state.human_mbti = mbti(raw.human_mbti);
      if (!state.partnerChosen && !state.persona_name) {
        state.persona_mbti = lookupMbtiRecommendation(state.human_mbti).recommended;
      }
      break;
    case "set_gender":
      requireStep(2);
      if (raw.gender !== "Male" && raw.gender !== "Female") throw new Error("Invalid gender");
      state.persona_gender = raw.gender;
      break;
    case "set_partner_mbti":
      requireStep(3, 4);
      state.persona_mbti = mbti(raw.partner_mbti);
      state.partnerChosen = true;
      break;
    case "set_name":
      requireStep(3, 4);
      if (raw.rejected_names !== undefined) {
        if (!Array.isArray(raw.rejected_names) || !raw.rejected_names.length || raw.rejected_names.length > 30) {
          throw new Error("Invalid name list");
        }
        state.rejected_names = Array.from(new Set([
          ...state.rejected_names ?? [], ...raw.rejected_names.map((name) => scalar(name, 80)),
        ])).slice(-30);
        if (raw.persona_name === undefined) {
          state.step = 4;
          return state;
        }
      }
      state.persona_name = scalar(raw.persona_name, 80);
      if (/[<>#]/u.test(state.persona_name)) throw new Error("Invalid name");
      break;
    case "set_age":
      requireStep(5);
      if (typeof raw.persona_age !== "number") throw new Error("Invalid age");
      resolveAgeBand(raw.persona_age);
      state.persona_age = raw.persona_age;
      break;
    case "set_support_mode": {
      requireStep(6);
      const values = preferenceValues(raw);
      Object.assign(state.user_facts, values);
      for (const key of SUPPORT_MODE_ORDER) if (Object.hasOwn(values, key)) delete state.reused[key];
      break;
    }
    case "set_user_facts":
      requireStep(7);
      for (const [key] of USER_SCALARS) {
        if (raw[key] === undefined) continue;
        const value = scalar(raw[key]);
        if (key === "timezone") new Intl.DateTimeFormat("en", { timeZone: value });
        state.user_facts[key] = value;
        delete state.reused[key];
      }
      if (raw.notes !== undefined) {
        state.note = scalar(raw.notes, 2000);
        delete state.duplicateNote;
      }
      state.factsReviewed = true;
      break;
  }
  state.step = nextQuestion(state);
  if (state.persona_gender !== current.persona_gender || state.persona_mbti !== current.persona_mbti ||
      state.persona_name !== current.persona_name || state.persona_age !== current.persona_age) {
    delete state.generated;
    delete state.input_digest;
    delete state.synthesis;
    if (state.persona_age !== current.persona_age || state.persona_mbti !== current.persona_mbti) delete state.sample;
  }
  return state;
}

const stepActions = Object.keys(ANSWERS) as (keyof typeof ANSWERS)[];
const batchKeys = new Set<string>([...Object.values(ANSWERS).flat(), "keep_personal_details"]);

/** Keep out-of-order answers private until all preceding questions have been addressed. */
export function collect(current: State, fields: Record<string, unknown>) {
  if (Object.keys(fields).some(k => !batchKeys.has(k)) ||
      (fields.keep_personal_details !== undefined && fields.keep_personal_details !== true)) throw new Error("invalid_answer");
  const previous = current.pendingAnswers ?? {};
  const pending = { ...previous, ...fields };
  const containsPreferences = (input: Record<string, unknown>) =>
    ANSWERS.set_support_mode.some(key => Object.hasOwn(input, key));
  if (containsPreferences(fields)) {
    delete pending.support_field;
    delete pending.support_value;
    const saved = containsPreferences(previous) ? preferenceValues(previous) : {};
    pending.preferences = { ...saved, ...preferenceValues(fields) };
  }
  let state = current;
  for (const [index, action] of stepActions.entries()) {
    const step = index + 1;
    if (state.step < step && !(state.step === 3 && action === "set_name")) break;
    const keys = ANSWERS[action].filter(k => Object.hasOwn(pending, k));
    const skipDetails = action === "set_user_facts" && pending.keep_personal_details;
    if (!keys.length && !skipDetails) {
      if (step === state.step && step === 3 && pending.persona_name) continue;
      if (state.step === step) break;
      continue;
    }
    const acceptSuggested = action === "set_name" && state.step === 3 && pending.persona_name;
    if (state.step < step && !acceptSuggested) break;
    const payload = Object.fromEntries(keys.map(k => [k, pending[k]]));
    state = answer(state.step > step ? jump(state, step) : state, { action, ...payload });
    for (const k of keys) delete pending[k];
    if (skipDetails) delete pending.keep_personal_details;
  }
  return { ...state, pendingAnswers: Object.keys(pending).length ? pending : undefined };
}
