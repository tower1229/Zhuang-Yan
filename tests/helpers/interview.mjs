import assert from "node:assert/strict";

export async function completeInterview(tools, {
  mode = "init",
  start = true,
  human = "INTJ",
  name = "Iris",
  age = 27,
  closeness = "respectful",
  first = "A",
  follow = ({ reserved: "A", respectful: "B", proactive: "C" })[closeness],
  partner = "A",
} = {}) {
  const interview = tools.find((t) => t.name === "persona_interview_advance");
  async function advance(action, params = {}) {
    const { details } = await interview.execute("interview-" + action, { action, ...params });
    assert.equal(details.ok, true, JSON.stringify(details));
    return details.state;
  }
  const initial = start ? await advance("start", { mode }) : await advance("status");
  const select = (question, choice) => advance("choose", { question, choice });
  if (initial.step === 0) await select("overwrite", "A");
  await select("type", human);
  await select("partner", partner);
  await select("gender", "B");
  await select("name", name);
  await select("age_group", String(age));
  await select("first_need_when_distressed", first);
  if (["A", "B", "C"].includes(first)) {
    await select(({ A: "closeness_preference", B: "pacing", C: "expressiveness" })[first], follow);
  }
  await select("address", "B");
  const ready = await select("preview", "A");
  assert.equal(ready.step, 8);
  assert.equal(ready.mode, mode);
  return ready;
}

export function commitInput(files) {
  const { "persona/PERSONA_PROFILE.md": profile, ...projections } = files;
  return { profile, projections };
}

export function withSample(files, state) {
  const { sample } = state;
  if (!sample) return files;
  const result = { ...files };
  if (state.preview_confirmed) {
    const entries = Object.entries(state.support_reception_mode);
    result["USER.md"] = ["- Name:", "- What to call them:", "- Pronouns:", "- Timezone:",
      ...(entries.length ? ["- Support reception mode:"] : []),
      ...entries.map(([key, value]) => "  - " + key + ": " + value)].join("\n") + "\n";
  }
  let profile = files["persona/PERSONA_PROFILE.md"];
  for (const [field, label] of [["home_city", "City"], ["home_country", "Home Country"], ["home_timezone", "Home Timezone"]]) {
    profile = profile.replace(new RegExp("^- " + field + ":.*$", "m"), () => "- " + field + ": " + sample[field]);
    result["IDENTITY.md"] = result["IDENTITY.md"].replace(new RegExp("^- " + label + ":.*$", "m"), () => "- " + label + ": " + sample[field]);
  }
  const area = sample.country_code === "CN" ? sample.home_area : sample.country_code + "/" + sample.home_area;
  result["persona/PERSONA_PROFILE.md"] = profile
    .replace(/^- occupation_style:.*$/m, "- occupation_style: 平日负责" + sample.occupation + "，每周四整理上次的记录。")
    .replace(/^- base_environment:.*$/m, "$&，" + area + "，" + sample.environment)
    .replace(/^- aesthetic_bias:.*$/m, "$&尤其喜欢" + sample.aesthetic)
    .replace(/^- plausible_activities:$/m, "$&\n  - 周末练习" + sample.hobbies[0] + "\n  - 自学" + sample.hobbies[1]);
  result["SOUL.md"] = files["SOUL.md"].replace(/^_她/m, "_想起" + sample.origin + "，她仍会因为" + sample.tension + "吃亏。她");
  const d = sample.disposition;
  if (d) {
    result["persona/PERSONA_PROFILE.md"] = result["persona/PERSONA_PROFILE.md"]
      .replace(/^- values:$/m, "$&\n  - " + d.drive)
      .replace(/^- cognitive_style:.*$/m, "$&我爱" + d.decision)
      .replace(/^- social_style:.*$/m, "$&争执时我会" + d.conflict);
    result["SOUL.md"] = result["SOUL.md"]
      .replace(/CORE-TRUTHS:BEGIN -->/, "$&\n- 我在" + d.tradeoff + "间权衡。\n- 我总会" + d.decision + "。")
      .replace("## Vibe", "## Vibe\n\n我用" + d.cadence + "说" + d.humor + "。");
  }
  return result;
}
