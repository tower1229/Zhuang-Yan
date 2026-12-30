import {
  isSupportValue,
  nextMissingSupportField,
  parseSupportReceptionBlock,
  SUPPORT_MODE_ORDER,
  type SupportReceptionMode,
} from "../contracts/support_reception";
import { extractIdentityFields } from "../profile/identity_card";
import { extractUserNotes, extractUserScalarFields } from "../profile/user_file";
import {
  readTextFileIfExists,
  readWorkspaceUser,
  resolveWorkspaceFilePath,
} from "../profile/workspace_files";
import type { HomeLocation, InterviewSessionState } from "../types/persona_contract";
import { isValidMbtiCode, lookupMbtiRecommendation } from "./mbti_lookup";

export const INTERVIEW_ACTIONS = [
  "start",
  "confirm_overwrite",
  "set_human_mbti",
  "set_gender",
  "set_partner_mbti",
  "set_name",
  "set_age",
  "set_support_mode",
  "set_user_facts",
  "confirm_preview",
  "cancel",
  "status",
] as const;

export type JumpableInterviewStep = 2 | 3 | 5 | 6 | 7;
export type StepActionName = Exclude<(typeof INTERVIEW_ACTIONS)[number], "start" | "status" | "cancel">;

const JUMPABLE_STEPS = new Set<number>([2, 3, 5, 6, 7]);
const PERSONA_NAME_FORBIDDEN_RE = /[\r\n\x00-\x1f<>#]|<!--|-->/u;
const LEAKED_CONTROL_TOKEN_RE = /<ctrl\d+>|<\|[^|\r\n]{1,40}\|>/i;
const SCALAR_FORBIDDEN_RE = /[\r\n\x00-\x1f]|<!--|-->/u;
const NOTES_FORBIDDEN_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]|<!--|-->/u;
const MAX_REJECTED_NAMES = 30;
const MAX_PERSONA_NAME_LEN = 24;
const MAX_USER_SCALAR_LEN = 80;
const MAX_USER_NOTES_LEN = 2000;

export interface InterviewAdvanceInput {
  action: (typeof INTERVIEW_ACTIONS)[number];
  mode?: "init" | "rebuild";
  language?: "zh" | "en";
  existingTargets?: string[];
  restart?: boolean;
  requestedCity?: HomeLocation;
  cityPool?: string;
  sampleForDraft?: (state: InterviewSessionState) => Promise<NonNullable<InterviewSessionState["sample"]>>;
  workspaceKey?: string;
  workspaceDir?: string;
  confirmed?: boolean;
  human_mbti?: string;
  gender?: "Male" | "Female";
  partner_mbti?: string;
  persona_name?: string;
  rejected_names?: string[];
  persona_age?: number;
  support_field?: keyof SupportReceptionMode;
  support_value?: string;
  reuse_saved?: boolean;
  skip_remaining?: boolean;
  user_facts?: InterviewSessionState["user_facts"] & { reuse_existing?: boolean };
  jump_to_step?: JumpableInterviewStep;
}

export type StepActionOutcome =
  | { kind: "error"; state: InterviewSessionState; message: string }
  | { kind: "cancel"; message: string }
  | { kind: "save"; state: InterviewSessionState; message: string }
  | { kind: "confirm_preview"; state: InterviewSessionState; message: string };

const fail = (state: InterviewSessionState, message: string): StepActionOutcome => ({
  kind: "error",
  state,
  message,
});
const save = (state: InterviewSessionState, message: string): StepActionOutcome => ({
  kind: "save",
  state,
  message,
});

export function validatePersonaName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PERSONA_NAME_LEN || PERSONA_NAME_FORBIDDEN_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function mergeRejectedNames(existing: string[] | undefined, incoming: unknown): string[] | undefined {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: unknown) => {
    const valid = validatePersonaName(candidate);
    if (!valid) return;
    const key = valid.toLowerCase();
    if (seen.has(key) || result.length >= MAX_REJECTED_NAMES) return;
    seen.add(key);
    result.push(valid);
  };
  for (const item of existing ?? []) add(item);
  if (Array.isArray(incoming)) for (const item of incoming) add(item);
  return result.length > 0 ? result : undefined;
}

export function validateOptionalScalar(raw: unknown): { ok: true; value: string } | { ok: false } {
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (
    trimmed.length > MAX_USER_SCALAR_LEN ||
    SCALAR_FORBIDDEN_RE.test(trimmed) ||
    LEAKED_CONTROL_TOKEN_RE.test(trimmed)
  ) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function validateOptionalNotes(raw: unknown): { ok: true; value: string } | { ok: false } {
  if (typeof raw !== "string") return { ok: false };
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (
    normalized.length > MAX_USER_NOTES_LEN ||
    NOTES_FORBIDDEN_RE.test(normalized) ||
    LEAKED_CONTROL_TOKEN_RE.test(normalized)
  ) {
    return { ok: false };
  }
  return { ok: true, value: normalized };
}

export function cancelledMessage(language: "zh" | "en"): string {
  return language === "zh" ? "已取消，档案未改动。" : "Cancelled. No files changed.";
}

function hasCompletedUserFacts(state: InterviewSessionState): boolean {
  return Boolean(state.user_facts.pronouns?.trim() || state.user_facts.pronouns_asked);
}

function hasPendingApproval(state: InterviewSessionState): boolean {
  return state.approval?.status === "pending";
}

function readPreviousIdentityName(workspaceDir: string): string | undefined {
  try {
    const identityText = readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "IDENTITY.md"));
    return identityText ? extractIdentityFields(identityText).name : undefined;
  } catch {
    return undefined;
  }
}

function handleConfirmOverwrite(
  current: InterviewSessionState,
  input: InterviewAdvanceInput,
): StepActionOutcome {
  if (current.step !== 0) return fail(current, `confirm_overwrite is only valid at Step 0 (current step: ${current.step}).`);
  if (typeof input.confirmed !== "boolean") return fail(current, "confirm_overwrite requires boolean `confirmed`.");
  if (!input.confirmed) return { kind: "cancel", message: cancelledMessage(current.interview_language) };

  let savedPreferences: Partial<SupportReceptionMode> | undefined;
  const seededUserFacts: InterviewSessionState["user_facts"] = { ...current.user_facts };
  let rejectedNames = current.rejected_names;

  if (input.workspaceDir && current.existing_targets.includes("USER.md")) {
    const userRead = readWorkspaceUser(input.workspaceDir);
    if (userRead.status === "ok") {
      const parsed = parseSupportReceptionBlock(userRead.text);
      if (parsed.diagnostic === "ok" && Object.keys(parsed.preferences).length > 0) {
        savedPreferences = parsed.preferences;
      }
      const scalars = extractUserScalarFields(userRead.text);
      for (const key of ["name", "call_them", "pronouns", "timezone"] as const) {
        if (seededUserFacts[key] === undefined && scalars[key]) {
          seededUserFacts[key] = scalars[key];
          if (key === "pronouns") seededUserFacts.pronouns_asked = true;
        }
      }
      const notes = extractUserNotes(userRead.text);
      if (notes) seededUserFacts.existing_notes = notes;
      seededUserFacts.existing_seeded = true;
    }
  }
  if (input.workspaceDir && current.existing_targets.includes("IDENTITY.md")) {
    const oldName = readPreviousIdentityName(input.workspaceDir);
    if (oldName) rejectedNames = mergeRejectedNames(rejectedNames, [oldName]);
  }

  const next: InterviewSessionState = {
    ...current,
    overwrite_confirmed: true,
    saved_preferences: savedPreferences,
    rejected_names: rejectedNames,
    user_facts: seededUserFacts,
    step: 1,
  };
  return save(
    next,
    next.interview_language === "en"
      ? "Overwrite confirmed. Proceed to Step 1 (Human MBTI)."
      : "已确认继续。进入第 1 步（输入你的 MBTI）。",
  );
}

function handleSupportMode(
  current: InterviewSessionState,
  input: InterviewAdvanceInput,
): StepActionOutcome {
  if (current.step !== 6) return fail(current, `set_support_mode is only valid at Step 6 (current step: ${current.step}).`);
  const returnToPreview = current.return_to_preview === true;
  const returnPatch = returnToPreview ? { return_to_preview: false, preview_confirmed: false } : {};

  if (input.reuse_saved === true) {
    if (!current.saved_preferences || Object.keys(current.saved_preferences).length === 0) {
      return fail(current, "No saved support preferences available to reuse.");
    }
    const reused: Partial<SupportReceptionMode> = {};
    for (const field of SUPPORT_MODE_ORDER) {
      const val = current.saved_preferences[field];
      if (isSupportValue(field, val)) Object.assign(reused, { [field]: val });
    }
    if (Object.keys(reused).length === 0) return fail(current, "No valid saved support preferences available to reuse.");
    if (input.support_field !== undefined || input.support_value !== undefined) {
      const overrideField = input.support_field;
      if (!overrideField || !SUPPORT_MODE_ORDER.includes(overrideField) || !isSupportValue(overrideField, input.support_value)) {
        return fail(current, "Invalid support_field or support_value override alongside reuse_saved. Provide a valid field and enum value.");
      }
      Object.assign(reused, { [overrideField]: input.support_value });
    }
    const missing = nextMissingSupportField(reused);
    if (!returnToPreview && missing !== null) {
      const reusedCount = Object.keys(reused).length;
      return save(
        { ...current, support_reception_mode: reused, step: 6 },
        `Reused ${reusedCount} saved support preference(s). Next missing preference: ${missing}.`,
      );
    }
    return save(
      { ...current, support_reception_mode: reused, ...returnPatch, step: returnToPreview ? 8 : 7 },
      returnToPreview
        ? "Reused saved support reception preferences. Returning to Step 8 (Preview)."
        : "Reused saved support reception preferences. Proceed to Step 7 (User Facts).",
    );
  }

  if (input.skip_remaining === true) {
    return save(
      { ...current, ...returnPatch, step: returnToPreview ? 8 : 7 },
      returnToPreview ? "Returning to Step 8 (Preview)." : "Proceeding to Step 7 (User Facts).",
    );
  }

  const field = input.support_field;
  if (!field || !SUPPORT_MODE_ORDER.includes(field) || !isSupportValue(field, input.support_value)) {
    return fail(current, "Invalid support_field or support_value. Provide a valid field and enum value, or pass reuse_saved / skip_remaining.");
  }
  const nextMode: Partial<SupportReceptionMode> = { ...current.support_reception_mode, [field]: input.support_value };
  if (returnToPreview) {
    return save(
      { ...current, support_reception_mode: nextMode, return_to_preview: false, preview_confirmed: false, step: 8 },
      `Updated ${field}=${input.support_value}. Returning to Step 8 (Preview).`,
    );
  }
  const missing = nextMissingSupportField(nextMode);
  return save(
    { ...current, support_reception_mode: nextMode, step: missing === null ? 7 : 6 },
    missing === null
      ? "All 5 support preferences recorded. Proceed to Step 7 (User Facts)."
      : `Recorded ${field}=${input.support_value}. Next missing preference: ${missing}.`,
  );
}

function handleUserFacts(
  current: InterviewSessionState,
  input: InterviewAdvanceInput,
): StepActionOutcome {
  if (current.step !== 7) return fail(current, `set_user_facts is only valid at Step 7 (current step: ${current.step}).`);
  const incoming = input.user_facts ?? {};
  const merged: InterviewSessionState["user_facts"] = { ...current.user_facts };

  const canReadExistingUser = Boolean(
    input.workspaceDir && current.overwrite_confirmed && current.existing_targets.includes("USER.md"),
  );
  if (canReadExistingUser && !merged.existing_seeded && input.workspaceDir) {
    const userRead = readWorkspaceUser(input.workspaceDir);
    if (userRead.status === "ok") {
      const scalars = extractUserScalarFields(userRead.text);
      for (const key of ["name", "call_them", "pronouns", "timezone"] as const) {
        if (merged[key] === undefined && incoming[key] === undefined && scalars[key]) {
          merged[key] = scalars[key];
          if (key === "pronouns") merged.pronouns_asked = true;
        }
      }
      const existingNotes = extractUserNotes(userRead.text);
      if (existingNotes && !merged.existing_notes) merged.existing_notes = existingNotes;
      merged.existing_seeded = true;
    }
  }

  for (const key of ["name", "call_them", "pronouns", "timezone"] as const) {
    if (incoming[key] !== undefined) {
      const validated = validateOptionalScalar(incoming[key]);
      if (!validated.ok) {
        return fail(current, `Invalid user_facts.${key}. Must be a single-line string (<= ${MAX_USER_SCALAR_LEN} chars) without control characters or HTML comments.`);
      }
      merged[key] = validated.value || undefined;
    }
  }
  if (typeof incoming.pronouns_asked === "boolean") merged.pronouns_asked = incoming.pronouns_asked;
  if (merged.pronouns?.trim()) merged.pronouns_asked = true;
  if (incoming.notes !== undefined) {
    const validatedNotes = validateOptionalNotes(incoming.notes);
    if (!validatedNotes.ok) {
      return fail(current, `Invalid user_facts.notes. Must be <= ${MAX_USER_NOTES_LEN} chars without control characters or HTML comments.`);
    }
    merged.notes = validatedNotes.value || undefined;
    merged.notes_asked = true;
  }
  if (typeof incoming.notes_asked === "boolean") merged.notes_asked = incoming.notes_asked;

  if (!merged.pronouns?.trim() && !merged.pronouns_asked) {
    return fail(current, "Ask the user about pronouns (or record pronouns_asked: true if they prefer to leave it blank) before advancing to Step 8.");
  }
  return save(
    { ...current, user_facts: merged, preview_confirmed: false, return_to_preview: false, step: 8 },
    "Recorded user facts. Present the Step 8 preview for confirmation.",
  );
}

export function applyStepAction(
  current: InterviewSessionState,
  input: InterviewAdvanceInput & { action: StepActionName },
  pluginRootDir: string,
): StepActionOutcome {
  switch (input.action) {
    case "confirm_overwrite":
      return handleConfirmOverwrite(current, input);

    case "set_human_mbti": {
      if (current.step !== 1 || !current.overwrite_confirmed) {
        return fail(current, `set_human_mbti is only valid at Step 1 (current step: ${current.step}).`);
      }
      if (typeof input.human_mbti !== "string" || !isValidMbtiCode(input.human_mbti)) {
        return fail(current, "Invalid human_mbti. Provide a valid 4-letter MBTI code (e.g. INTJ, ENFP).");
      }
      const normalized = input.human_mbti.trim().toUpperCase();
      const lookup = lookupMbtiRecommendation(normalized, pluginRootDir);
      return save(
        { ...current, human_mbti: normalized, persona_mbti: lookup.recommended, lookup_result: lookup, step: 2 },
        `Recorded human MBTI ${normalized} (recommended partner: ${lookup.recommended}). Proceed to Step 2 (Gender).`,
      );
    }

    case "set_gender": {
      if (current.step !== 2) return fail(current, `set_gender is only valid at Step 2 (current step: ${current.step}).`);
      if (input.gender !== "Male" && input.gender !== "Female") {
        return fail(current, 'Invalid gender. Expected "Male" or "Female".');
      }
      return save(
        { ...current, persona_gender: input.gender, step: 3 },
        `Recorded persona gender ${input.gender}. Proceed to Step 3 (Partner MBTI & Name).`,
      );
    }

    case "set_partner_mbti": {
      const allowed = current.step === 3 || current.step === 4 || (current.step === 8 && !current.preview_confirmed);
      if (!allowed) {
        return fail(current, `set_partner_mbti is only valid at Step 3, 4, or pre-confirmation Step 8 (current step: ${current.step}).`);
      }
      if (hasPendingApproval(current)) {
        return fail(current, "Approval is currently pending. Wait for it to resolve before changing partner MBTI.");
      }
      if (typeof input.partner_mbti !== "string" || !isValidMbtiCode(input.partner_mbti)) {
        return fail(current, "Invalid partner_mbti. Provide a valid 4-letter MBTI code.");
      }
      const normalized = input.partner_mbti.trim().toUpperCase();
      const keepLookup = current.lookup_result?.recommended === normalized;
      return save(
        {
          ...current,
          persona_mbti: normalized,
          lookup_result: keepLookup ? current.lookup_result : undefined,
          sample: undefined,
          approval: undefined,
          preview_confirmed: false,
          return_to_preview: current.return_to_preview || current.step === 8,
          step: 3,
        },
        `Updated partner MBTI to ${normalized}. Suggest matching names at Step 3.`,
      );
    }

    case "set_name": {
      if (current.step !== 3 && current.step !== 4) {
        return fail(current, `set_name is only valid at Step 3 or 4 (current step: ${current.step}).`);
      }
      const mergedRejected = mergeRejectedNames(current.rejected_names, input.rejected_names);
      if (input.persona_name === undefined) {
        if (!input.rejected_names || input.rejected_names.length === 0) {
          return fail(current, "Provide persona_name to select a name, or rejected_names to refresh suggestions.");
        }
        return save({ ...current, rejected_names: mergedRejected, step: 3 }, "Recorded rejected names. Suggest a fresh batch at Step 3.");
      }
      const validName = validatePersonaName(input.persona_name);
      if (!validName) {
        return fail(current, "Invalid persona_name. Must be 1-24 single-line characters with no control characters, HTML, or markdown headers.");
      }
      const returnToPreview = Boolean(current.return_to_preview && current.persona_age && hasCompletedUserFacts(current));
      return save(
        {
          ...current,
          persona_name: validName,
          rejected_names: mergedRejected,
          ...(returnToPreview ? { return_to_preview: false, preview_confirmed: false } : {}),
          step: returnToPreview ? 8 : 5,
        },
        returnToPreview
          ? `Recorded persona name "${validName}". Returning to Step 8 (Preview).`
          : `Recorded persona name "${validName}". Proceed to Step 5 (Age).`,
      );
    }

    case "set_age": {
      if (current.step !== 5) return fail(current, `set_age is only valid at Step 5 (current step: ${current.step}).`);
      if (
        typeof input.persona_age !== "number" ||
        !Number.isSafeInteger(input.persona_age) ||
        input.persona_age < 16 ||
        input.persona_age > 99
      ) {
        return fail(current, "Invalid persona_age. Provide an integer between 16 and 99.");
      }
      const returnToPreview = Boolean(current.return_to_preview && hasCompletedUserFacts(current));
      return save(
        {
          ...current,
          persona_age: input.persona_age,
          ...(returnToPreview ? { return_to_preview: false, preview_confirmed: false } : {}),
          step: returnToPreview ? 8 : 6,
        },
        returnToPreview
          ? `Recorded persona age ${input.persona_age}. Returning to Step 8 (Preview).`
          : `Recorded persona age ${input.persona_age}. Proceed to Step 6 (Support Reception Mode).`,
      );
    }

    case "set_support_mode":
      return handleSupportMode(current, input);

    case "set_user_facts":
      return handleUserFacts(current, input);

    case "confirm_preview": {
      if (current.step !== 8) return fail(current, `confirm_preview is only valid at Step 8 (current step: ${current.step}).`);
      if (hasPendingApproval(current)) {
        return fail(current, "Approval is currently pending. Wait for it to resolve before editing or re-confirming.");
      }
      if (input.jump_to_step !== undefined) {
        if (!JUMPABLE_STEPS.has(input.jump_to_step)) return fail(current, "Invalid jump_to_step. Allowed steps: 2, 3, 5, 6, 7.");
        return save(
          { ...current, step: input.jump_to_step, preview_confirmed: false, sample: undefined, approval: undefined, return_to_preview: true },
          `Jumped back to Step ${input.jump_to_step} for editing.`,
        );
      }
      if (typeof input.confirmed !== "boolean") return fail(current, "confirm_preview requires boolean `confirmed` or `jump_to_step`.");
      if (!input.confirmed) return { kind: "cancel", message: cancelledMessage(current.interview_language) };
      if (!current.overwrite_confirmed || !current.human_mbti || !current.persona_mbti || !current.persona_gender || !current.persona_name || !current.persona_age) {
        return fail(current, "Interview is missing required fields. Complete earlier steps first.");
      }
      return {
        kind: "confirm_preview",
        state: { ...current, preview_confirmed: true, approval: undefined, return_to_preview: false },
        message: "Preview confirmed and sample locked. Draft all 5 files and commit.",
      };
    }
  }
}
