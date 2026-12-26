import { isSupportValue, SUPPORT_MODE_ORDER, type SupportReceptionMode } from "../contracts/support_reception";
import { extractIdentityFields } from "../profile/identity_card";
import type { InterviewSessionState, PersonaContractV1 } from "../types/persona_contract";

function equalFact(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function userValue(text: string, field: string): string | undefined {
  const matches = [...text.matchAll(new RegExp(`^[ \\t]*- ${field}:[ \\t]*(.*)$`, "gim"))];
  return matches.length === 1 ? matches[0][1].trim() : undefined;
}

export function validateDraftConsistency(
  identityText: string,
  userText: string,
  contract: PersonaContractV1,
  errors: string[],
  interview?: InterviewSessionState,
): PersonaContractV1 {
  const card = extractIdentityFields(identityText, errors);
  const identity = contract.identity;
  const rich = contract.rich;
  const facts = [
    ["name", "display_name", rich?.display_name, interview?.persona_name],
    ["age", "age", rich?.age, interview?.persona_age?.toString()],
    ["gender", "gender", rich?.gender, interview?.persona_gender],
    ["mbti", "mbti", rich?.mbti, interview?.persona_mbti],
    ["language", "primary_language", rich?.primary_language],
    ["city", "home_city", identity.home_city],
    ["homeCountry", "home_country", identity.home_country],
    ["homeTimezone", "home_timezone", identity.home_timezone],
  ] as const;
  for (const [key, field, value, locked] of facts) {
    const actual = card[key];
    if (!actual) {
      errors.push(`IDENTITY.md is missing managed field: ${key}`);
    } else if (!value || !equalFact(actual, value)) {
      errors.push(`IDENTITY.md ${key} does not match PERSONA_PROFILE.md ${field}`);
    }
    if (locked && (!value || !equalFact(locked, value))) {
      errors.push(`PERSONA_PROFILE.md ${field} conflicts with the interview`);
    }
  }

  if (!userText.trimStart().startsWith("- Name:")) errors.push('USER.md must start with "- Name:"');
  for (const [key, label] of [
    ["name", "Name"], ["call_them", "What to call them"], ["pronouns", "Pronouns"], ["timezone", "Timezone"],
  ] as const) {
    const actual = userValue(userText, label);
    const locked = interview?.user_facts[key] ??
      (key === "pronouns" && interview?.user_facts.pronouns_asked ? "" : undefined);
    if (actual === undefined) errors.push(`USER.md requires a single ${label} field`);
    else if (locked !== undefined && !equalFact(actual, locked)) {
      errors.push(`USER.md ${label} conflicts with the interview`);
    }
  }
  const modes = [...userText.matchAll(/^- Support reception mode:[ \t]*\r?\n((?:[ \t]+-[^\r\n]*(?:\r?\n|$))*)/gim)];
  const mode = modes.length === 1 ? modes[0][1] : undefined;
  if (!mode) errors.push('USER.md must include one structured "Support reception mode:" block');
  const preferences: Partial<SupportReceptionMode> = {};
  function checkPreference<K extends keyof SupportReceptionMode>(field: K) {
    const value = userValue(mode ?? "", field)?.toLowerCase();
    if (!isSupportValue(field, value)) {
      errors.push(`USER.md Support reception mode missing or invalid "${field}"`);
      return;
    }
    if (interview && interview.support_reception_mode[field] !== value) {
      errors.push(`USER.md ${field} conflicts with the interview`);
    }
    preferences[field] = value;
  }
  SUPPORT_MODE_ORDER.forEach(checkPreference);
  const closeness = preferences.closeness_preference;
  if (!closeness || closeness === contract.soul.closeness_preference) return contract;
  if (contract.soul.closeness_preference) {
    errors.push("USER.md closeness_preference conflicts with PERSONA_PROFILE.md");
    return contract;
  }
  return { ...contract, soul: { ...contract.soul, closeness_preference: closeness } };
}
