import { MAX_USER_MD_BYTES, parseSupportReceptionBlock, SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import { extractIdentityFields } from "../profile/identity_card";
import { patchUserManagedFields } from "../profile/user_file";
import type { InterviewSessionState, PersonaContractV1 } from "../types/persona_contract";

function equalFact(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  zh: "zh",
  "zh-cn": "zh",
  "zh-hans": "zh",
  "zh-sg": "zh",
  "zh-tw": "zh",
  "zh-hant": "zh",
  "zh-hk": "zh",
  chinese: "zh",
  中文: "zh",
  简体中文: "zh",
  繁体中文: "zh",
  汉语: "zh",
  普通话: "zh",
  en: "en",
  "en-us": "en",
  "en-gb": "en",
  "en-au": "en",
  "en-ca": "en",
  english: "en",
  英文: "en",
  英语: "en",
};

export function normalizeLanguageTag(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  return LANGUAGE_ALIASES[normalized] ?? normalized;
}

function equalLanguage(a: string, b: string): boolean {
  return normalizeLanguageTag(a) === normalizeLanguageTag(b);
}

function userValue(text: string, field: string): string | undefined {
  const matches = [...text.matchAll(new RegExp(`^- ${field}:[ \\t]*(.*)$`, "gim"))];
  return matches.length === 1 ? matches[0][1].trim() : undefined;
}

export function validateDraftConsistency(
  identityText: string,
  userText: string,
  contract: PersonaContractV1,
  errors: string[],
  interview?: InterviewSessionState,
  existingUserText?: string,
) {
  const card = extractIdentityFields(identityText, errors);
  const identity = contract.identity;
  const rich = contract.rich;
  const facts = [
    ["name", "display_name", rich?.display_name, interview?.persona_name],
    ["age", "age", rich?.age, interview?.persona_age?.toString()],
    ["gender", "gender", rich?.gender, interview?.persona_gender],
    ["mbti", "mbti", rich?.mbti, interview?.persona_mbti],
    ["language", "primary_language", rich?.primary_language],
    ["city", "home_city", identity.home_city, interview?.sample?.home_city],
    ["homeCountry", "home_country", identity.home_country, interview?.sample?.home_country],
    ["homeTimezone", "home_timezone", identity.home_timezone, interview?.sample?.home_timezone],
  ] as const;
  for (const [key, field, value, locked] of facts) {
    const actual = card[key];
    const matches = key === "language" ? equalLanguage : equalFact;
    if (!actual) {
      errors.push(`IDENTITY.md is missing managed field: ${key}`);
    } else if (!value || !matches(actual, value)) {
      errors.push(`IDENTITY.md ${key} does not match PERSONA_PROFILE.md ${field}`);
    }
    if (locked && (!value || !equalFact(locked, value))) {
      errors.push(`PERSONA_PROFILE.md ${field} conflicts with the interview`);
    }
  }

  const sample = interview?.sample;
  if (sample) {
    const motifs = [
      ...(sample.home_area ? [["base_environment", identity.base_environment,
        sample.country_code === "CN" ? sample.home_area : sample.country_code + "/" + sample.home_area] as const] : []),
      ["occupation_style", identity.occupation_style, sample.occupation],
      ["base_environment", identity.base_environment, sample.environment],
      ["aesthetic_bias", contract.soul.aesthetic_bias, sample.aesthetic],
      ...sample.hobbies.map((hobby) => ["plausible_activities", contract.scene.plausible_activities.join("\n"), hobby] as const),
    ] as const;
    for (const [field, prose, motif] of motifs) {
      if (!prose?.toLowerCase().includes(motif.toLowerCase())) {
        errors.push("PERSONA_PROFILE.md " + field + " must incorporate the sampled motif (" + motif + ")");
      }
    }
  }

  const userBytes = Buffer.byteLength(userText);
  if (userBytes > MAX_USER_MD_BYTES) {
    errors.push("USER.md exceeds the 256 KiB preference reader limit");
  } else if (existingUserText) {
    try {
      patchUserManagedFields(existingUserText, userText);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!userText.trimStart().startsWith("- Name:")) errors.push('USER.md must start with "- Name:"');
  for (const [key, label] of [
    ["name", "Name"], ["call_them", "What to call them"], ["pronouns", "Pronouns"], ["timezone", "Timezone"],
  ] as const) {
    const actual = userValue(userText, label);
    const locked = interview ? interview.user_facts[key] ?? "" : undefined;
    if (actual === undefined) errors.push(`USER.md requires a single ${label} field`);
    else if (locked !== undefined && !equalFact(actual, locked)) {
      errors.push(`USER.md ${label} conflicts with the interview`);
    }
  }
  const { preferences, diagnostic } = parseSupportReceptionBlock(userText);
  if (diagnostic !== "ok" && diagnostic !== "absent") {
    errors.push(`USER.md must include one structured "Support reception mode:" block with canonical values (${diagnostic})`);
  }
  for (const field of SUPPORT_MODE_ORDER) {
    const value = preferences[field];
    if (interview && interview.support_reception_mode[field] !== value) {
      errors.push(`USER.md ${field} conflicts with the interview`);
    }
  }
  const closeness = preferences.closeness_preference;
  if (contract.soul.closeness_preference && (interview || closeness) && closeness !== contract.soul.closeness_preference) {
    errors.push("USER.md closeness_preference conflicts with PERSONA_PROFILE.md");
  }
  return {
    preferences,
    contract: closeness && !contract.soul.closeness_preference
      ? { ...contract, soul: { ...contract.soul, closeness_preference: closeness } }
      : contract,
  };
}
