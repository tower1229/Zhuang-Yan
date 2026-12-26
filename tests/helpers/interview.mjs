import assert from "node:assert/strict";

export async function completeInterview(tools, {
  mode = "init",
  start = true,
  human = "INTJ",
  name = "Iris",
  age = 27,
  closeness = "respectful",
} = {}) {
  const interview = tools.find((t) => t.name === "persona_interview_advance");
  async function advance(action, params = {}) {
    const { details } = await interview.execute("interview-" + action, { action, ...params });
    assert.equal(details.ok, true, JSON.stringify(details));
    return details.state;
  }
  const initial = start ? await advance("start", { mode }) : await advance("status");
  if (initial.step === 0) await advance("confirm_overwrite", { confirmed: true });
  await advance("set_human_mbti", { human_mbti: human });
  await advance("set_gender", { gender: "Female" });
  await advance("set_name", { persona_name: name });
  await advance("set_age", { persona_age: age });
  for (const [field, value] of Object.entries({
    expressiveness: "medium",
    pacing: "medium",
    closeness_preference: closeness,
    emotional_intensity_tolerance: "medium",
    first_need_when_distressed: "clarity_first",
  })) {
    await advance("set_support_mode_field", { support_field: field, support_value: value });
  }
  const ready = await advance("set_user_facts", {
    user_facts: { name: "Lin", call_them: "Lin", pronouns: "he/him", timezone: "Asia/Shanghai" },
  });
  assert.equal(ready.step, 8);
  assert.equal(ready.mode, mode);
  return ready;
}

export function commitInput(files) {
  const { "persona/PERSONA_PROFILE.md": profile, ...projections } = files;
  return { profile, projections };
}
