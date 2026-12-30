import assert from "node:assert/strict";

const SUPPORT_FIELDS = [
  "expressiveness",
  "pacing",
  "closeness_preference",
  "emotional_intensity_tolerance",
  "first_need_when_distressed",
];

export async function completeInterview(tools, {
  mode = "init",
  start = true,
  language = "zh",
  human = "INTJ",
  gender = "Female",
  partner,
  name = "Iris",
  age = 27,
  closeness = "respectful",
  support,
  userFacts = { pronouns_asked: true },
} = {}) {
  const interview = tools.find((t) => t.name === "persona_interview_advance");
  async function advance(action, params = {}) {
    const { details } = await interview.execute("interview-" + action, { action, ...params });
    assert.equal(details.ok, true, JSON.stringify(details));
    return details.state;
  }

  const initial = start ? await advance("start", { mode, language }) : await advance("status");
  if (initial.step === 0) {
    await advance("confirm_overwrite", { confirmed: true });
  }
  await advance("set_human_mbti", { human_mbti: human });
  await advance("set_gender", { gender });
  if (partner) {
    await advance("set_partner_mbti", { partner_mbti: partner });
  }
  await advance("set_name", { persona_name: name });
  await advance("set_age", { persona_age: age });

  if (support === "reuse_saved") {
    await advance("set_support_mode", { reuse_saved: true });
  } else if (support === "skip") {
    await advance("set_support_mode", { skip_remaining: true });
  } else {
    const values = support ?? {
      expressiveness: "medium",
      pacing: "medium",
      closeness_preference: closeness,
      emotional_intensity_tolerance: "medium",
      first_need_when_distressed: "emotion_first",
    };
    let latestStep = 6;
    for (const field of SUPPORT_FIELDS) {
      if (values[field] !== undefined) {
        const next = await advance("set_support_mode", {
          support_field: field,
          support_value: values[field],
        });
        latestStep = next.step;
      }
    }
    if (latestStep === 6) {
      await advance("set_support_mode", { skip_remaining: true });
    }
  }

  await advance("set_user_facts", { user_facts: userFacts });
  const ready = await advance("confirm_preview", { confirmed: true });
  assert.equal(ready.step, 8);
  assert.equal(ready.mode, mode);
  assert.equal(ready.preview_confirmed, true);
  return ready;
}

export function commitInput(files) {
  return {
    profile: files["persona/PERSONA_PROFILE.md"],
    projections: {
      soul: files["SOUL.md"],
      memory: files["MEMORY.md"],
      identity: files["IDENTITY.md"],
      user: files["USER.md"],
    },
  };
}

export function withSample(files, state) {
  const { sample } = state;
  if (!sample) return files;
  const result = { ...files };
  if (state.preview_confirmed) {
    const facts = state.user_facts ?? {};
    const entries = SUPPORT_FIELDS
      .filter((field) => state.support_reception_mode?.[field])
      .map((field) => [field, state.support_reception_mode[field]]);
    const lines = [
      `- Name: ${facts.name ?? ""}`.trimEnd(),
      `- What to call them: ${facts.call_them ?? ""}`.trimEnd(),
      `- Pronouns: ${facts.pronouns ?? ""}`.trimEnd(),
      `- Timezone: ${facts.timezone ?? ""}`.trimEnd(),
      ...(entries.length ? ["- Support reception mode:"] : []),
      ...entries.map(([key, value]) => `  - ${key}: ${value}`),
    ];
    if (facts.notes?.trim()) {
      lines.push(`- Notes: ${facts.notes.trim()}`);
    }
    result["USER.md"] = lines.join("\n") + "\n";
  }
  let profile = files["persona/PERSONA_PROFILE.md"];
  for (const [field, label] of [
    ["home_city", "City"],
    ["home_country", "Home Country"],
    ["home_timezone", "Home Timezone"],
  ]) {
    profile = profile.replace(new RegExp("^- " + field + ":.*$", "m"), () => "- " + field + ": " + sample[field]);
    result["IDENTITY.md"] = result["IDENTITY.md"].replace(
      new RegExp("^- " + label + ":.*$", "m"),
      () => "- " + label + ": " + sample[field],
    );
  }
  const area = sample.country_code === "CN" ? sample.home_area : sample.country_code + "/" + sample.home_area;
  result["persona/PERSONA_PROFILE.md"] = profile
    .replace(/^- occupation_style:.*$/m, "- occupation_style: 平日负责" + sample.occupation + "，每周四整理上次的记录。")
    .replace(/^- base_environment:.*$/m, "$&，" + area + "，" + sample.environment)
    .replace(/^- aesthetic_bias:.*$/m, "$&尤其喜欢" + sample.aesthetic)
    .replace(/^- plausible_activities:$/m, "$&\n  - 周末练习" + sample.hobbies[0] + "\n  - 自学" + sample.hobbies[1]);
  return result;
}
