// Historical v2 five-file fixture builder for offline compatibility checks only.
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
