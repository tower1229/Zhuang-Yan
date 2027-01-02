import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildPersonaContractFromProfile,
  parsePersonaProfileMarkdown,
  parseWorldRhythmConstraintsText,
  renderPersonaProfileMarkdown,
} = require("../dist/src/profile/profile_markdown.js");
const {
  extractIdentityFields,
  patchIdentityManagedFields,
  patchIdentityRelocation,
} = require("../dist/src/profile/identity_card.js");
const { replaceTarget, readTarget, WORKSPACE_TARGET_PATHS } = require("../dist/src/profile/workspace_files.js");
const { patchUser, planUserUpdate, inspectUser } = require("../dist/src/profile/user_file.js");
const { MAX_USER_MD_BYTES } = require("../dist/src/contracts/support_reception.js");
const { buildValidDraftFiles } = await import("./helpers/persona-draft-fixture.mjs");

test("a failed replacement reports both the write error and any unremoved temporary file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-write-"));
  const target = path.join(dir, "USER.md");
  const writeError = new Error("replace failed");
  const cleanupError = new Error("file locked");
  const remove = fs.rmSync;
  let staged;
  t.after(() => remove(dir, { recursive: true, force: true }));
  fs.writeFileSync(target, "original");
  t.mock.method(fs, "renameSync", (source) => {
    staged = source;
    throw writeError;
  });
  t.mock.method(fs, "unlinkSync", (file, options) => {
    if (file === staged) throw cleanupError;
    return remove(file, options);
  });
  assert.throws(() => replaceTarget(dir, "USER.md", readTarget(dir, "USER.md"), "draft"), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [writeError, cleanupError]);
    assert.match(error.message, /replace failed/);
    assert.ok(error.message.includes(path.basename(staged)));
    return true;
  });
  assert.equal(fs.readFileSync(target, "utf8"), "original");
});

test("PERSONA_PROFILE.md parse -> contract -> render -> parse round-trip is lossless for rich fields and closeness_preference", () => {
  for (const closenessPreference of ["reserved", "respectful", "proactive"]) {
    const files = buildValidDraftFiles({ closenessPreference });
    const withExtraRhythm = files["persona/PERSONA_PROFILE.md"].replace(
      /- world_rhythm_constraints:.*$/m,
      '- world_rhythm_constraints: {"sleep":{"start":"00:30","end":"08:30"},"exercise":{"start":"18:00","end":"19:00"},"errands":{"start":"15:00","end":"16:00"}}',
    );
    const parsed1 = parsePersonaProfileMarkdown(withExtraRhythm);
    const contract1 = buildPersonaContractFromProfile(parsed1);
    const rendered = renderPersonaProfileMarkdown(contract1, {
      revision: 3,
      updated_at: "2026-12-26T00:00:00.000Z",
    });
    const parsed2 = parsePersonaProfileMarkdown(rendered);
    const contract2 = buildPersonaContractFromProfile(parsed2);

    assert.deepEqual(contract2, contract1);
    assert.equal(contract2.soul.closeness_preference, closenessPreference);
    assert.equal(contract2.soul.aesthetic_bias, contract1.soul.aesthetic_bias);
    assert.equal(contract2.appearance.appearance_priority, contract1.appearance.appearance_priority);
    assert.equal(contract2.rich.display_name, contract1.rich.display_name);
    assert.equal(contract2.rich.age, contract1.rich.age);
    assert.equal(contract2.rich.gender, contract1.rich.gender);
    assert.equal(contract2.rich.mbti, contract1.rich.mbti);
    assert.equal(contract2.rich.life_stage, contract1.rich.life_stage);
    assert.equal(contract2.rich.mobility_radius, contract1.rich.mobility_radius);
    assert.equal(contract2.rich.aesthetic_bias, contract1.rich.aesthetic_bias);
    assert.equal(contract2.rich.appearance_priority, contract1.rich.appearance_priority);
    assert.deepEqual(contract2.world_rhythm_constraints, contract1.world_rhythm_constraints);
    assert.match(rendered, new RegExp(`^- closeness_preference: ${closenessPreference}$`, "m"));
    assert.match(rendered, /^- aesthetic_bias:/m);
    assert.match(rendered, /^- appearance_priority:/m);
    assert.match(rendered, /^- revision: 3$/m);
  }
});

test("single bracketed list items stay literal on profile export and re-import", () => {
  const files = buildValidDraftFiles();
  const contract = buildPersonaContractFromProfile(parsePersonaProfileMarkdown(files["persona/PERSONA_PROFILE.md"]));
  contract.identity.common_zones = ["[park, flat]"];
  contract.appearance.style_constraints = ["[]"];
  const exported = renderPersonaProfileMarkdown(contract);
  assert.deepEqual(buildPersonaContractFromProfile(parsePersonaProfileMarkdown(exported)), contract);
});

test("IDENTITY.md rebuild preserves Avatar/AvatarsDir/third-party lines without carrying over stale Creature/Vibe/Emoji", () => {
  const existing = [
    "- Name: OldIris",
    "- Creature: 旧身份标签",
    "- Vibe: 旧氛围描述",
    "- Emoji: 🌧️",
    "- Avatar: avatars/stella-selfie.png",
    "- AvatarsDir: avatars/",
    "- CustomTag: keep-me",
    "- Age: 27",
    "- City: 成都",
  ].join("\n");

  const rebuilt = patchIdentityManagedFields(existing, {
    name: "Clara", creature: "human", vibe: "calm", emoji: "🌻",
    age: "29",
    gender: "Female",
    city: "杭州",
    homeCountry: "中国",
    homeTimezone: "Asia/Shanghai",
    language: "中文",
    mbti: "INFJ",
  });

  assert.match(rebuilt, /^- Name: Clara$/m);
  assert.match(rebuilt, /^- City: 杭州$/m);
  assert.match(rebuilt, /^- Avatar: avatars\/stella-selfie\.png$/m);
  assert.match(rebuilt, /^- AvatarsDir: avatars\/$/m);
  assert.match(rebuilt, /^- CustomTag: keep-me$/m);
  assert.doesNotMatch(rebuilt, /旧身份标签/);
  assert.doesNotMatch(rebuilt, /旧氛围描述/);
  assert.doesNotMatch(rebuilt, /🌧️/);
});

test("Avatar fields are opaque user data even when the draft includes a non-empty or placeholder value", () => {
  const external = "* **Avatar:**  ./my  photo.png  \r\n- AvatarsDir: ./extras\r\n- Avatar:\r\n";
  assert.throws(() => patchIdentityRelocation(external, { city: "杭州\n- Avatar: injected.png" }), /single-line/);
  assert.throws(() => patchIdentityManagedFields(external, { vibe: "calm\r- Avatar: injected.png" }), /single-line/);
  for (const avatar of ["new.png", "{avatar image path}", "", undefined]) {
    const draft = { name: "Iris", avatar };
    const result = patchIdentityManagedFields("- Name: Old\r\n" + external, draft);
    assert.ok(result.startsWith("- Name: Iris\r\n" + external));
    assert.equal(result.match(/Avatar:/g).length, 2);
    assert.doesNotMatch(patchIdentityManagedFields("", draft), /Avatar/);
  }
});

test("legacy Home City maps to City without claiming external identity labels", () => {
  const external = "- Avatar: old.png\r\n- Public Name: Iris\r\n- AvatarsDir: photos/\r\n";
  const base = "* **Home City:** Chengdu\r\n" + external;
  assert.deepEqual(extractIdentityFields(base), { city: "Chengdu" });
  const relocated = patchIdentityRelocation(base, { city: "Hangzhou" });
  assert.equal(relocated, "- City: Hangzhou\r\n" + external);
  assert.deepEqual(extractIdentityFields(relocated), { city: "Hangzhou" });
});

test("parseWorldRhythmConstraintsText parses multiline YAML, array ranges, and { ranges } syntax", () => {
  const multiline = parseWorldRhythmConstraintsText(
    "sleep: { start: '01:00', end: '09:00' }\nwork_or_study: [{ start: '10:00', end: '12:00' }, { start: '14:00', end: '18:00' }]\nexercise: { ranges: [{ start: '18:30', end: '19:30' }] }",
  );
  assert.deepEqual(multiline, {
    sleep: { start: "01:00", end: "09:00" },
    work_or_study: {
      ranges: [
        { start: "10:00", end: "12:00" },
        { start: "14:00", end: "18:00" },
      ],
    },
    exercise: { start: "18:30", end: "19:30" },
  });
  assert.equal(parseWorldRhythmConstraintsText(""), undefined);
  assert.equal(parseWorldRhythmConstraintsText("sleep: { bad json"), undefined);
});

test("legacy fenced YAML, inline lists and indented rhythm blocks survive conversion and export", () => {
  const markdown = [
    "# PERSONA_PROFILE", "## Meta", "- home_city: Chengdu", "## Identity",
    "```yaml", "display name: Iris", "common_zones: [studio, park]", "",
    "routine_context:", "  - sketching", "\t- reading", "malformed", "```",
    "## Stable Memory", "- long_term_habits: [walking, tea]",
    "## Daily Rhythm Tendencies", "- world_rhythm_constraints:",
    "  sleep: {start: '23:00', end: '07:00'}",
    "  exercise: [{start: '17:00', end: '18:00'}]",
  ].join("\r\n");
  const parsed = parsePersonaProfileMarkdown(markdown);
  assert.equal(parsed.parse_warnings.length, 1);
  assert.match(parsed.parse_warnings[0], /malformed YAML line/);
  const contract = buildPersonaContractFromProfile(parsed);
  assert.equal(contract.rich.display_name, "Iris");
  assert.deepEqual(contract.identity.common_zones, ["studio", "park"]);
  assert.deepEqual(contract.identity.routine_context, ["sketching", "reading"]);
  assert.deepEqual(contract.memory.long_term_habits, ["walking", "tea"]);
  assert.deepEqual(contract.world_rhythm_constraints, {
    sleep: { start: "23:00", end: "07:00" },
    exercise: { start: "17:00", end: "18:00" },
  });
  const exported = renderPersonaProfileMarkdown(contract, { revision: 1, updated_at: "2026-12-26T00:00:00Z" });
  assert.deepEqual(buildPersonaContractFromProfile(parsePersonaProfileMarkdown(exported)), contract);
  assert.equal(parseWorldRhythmConstraintsText("sleep: {start: broken}"), undefined);
  assert.equal(parseWorldRhythmConstraintsText("{unparseable"), undefined);
  assert.equal(parsePersonaProfileMarkdown("  ").found, false);
});

test("R04 MEMORY.md managed-block patching replaces only BEGIN/END block and preserves external OpenClaw memory before, after, and unmarked", () => {
  const { patchMemoryManagedBlock } = require("../dist/src/profile/memory_file.js");
  const draft = [
    "<!-- PERSONA-SKILL:MEMORY:BEGIN -->",
    "## 1. Relationship State",
    "新的人格关系状态。",
    "<!-- PERSONA-SKILL:MEMORY:END -->",
  ].join("\n");

  // Case 1: External content before AND after markers
  const withMarkers = [
    "## External Top Notes",
    "- 2026-01-10: 用户去札幌滑雪",
    "",
    "<!-- PERSONA-SKILL:MEMORY:BEGIN -->",
    "## 1. Relationship State",
    "旧的人格关系状态。",
    "<!-- PERSONA-SKILL:MEMORY:END -->",
    "",
    "## External Bottom Notes",
    "- 2026-03-15: 项目上线复盘结论",
    "",
  ].join("\n");

  const patchedMarkers = patchMemoryManagedBlock(withMarkers, draft);
  assert.match(patchedMarkers, /## External Top Notes\n- 2026-01-10: 用户去札幌滑雪/);
  assert.match(patchedMarkers, /新的人格关系状态。/);
  assert.doesNotMatch(patchedMarkers, /旧的人格关系状态。/);
  assert.match(patchedMarkers, /## External Bottom Notes\n- 2026-03-15: 项目上线复盘结论/);

  // Case 2: Unmarked existing OpenClaw memory preserved intact after managed block
  const unmarked = "## Long-Term Memory\n- 用户养了一只橘猫叫阿橘\n- 偏好机械键盘红轴\n";
  const patchedUnmarked = patchMemoryManagedBlock(unmarked, draft);
  assert.ok(patchedUnmarked.startsWith("<!-- PERSONA-SKILL:MEMORY:BEGIN -->\n"));
  assert.ok(patchedUnmarked.includes("新的人格关系状态。"));
  assert.ok(patchedUnmarked.endsWith(unmarked));
});

test("only visible profile declarations can reach a legacy adoption, export or diagnostic", () => {
  const { validateProfile } = require("../dist/src/quality/profile_validation.js");
  const source = buildValidDraftFiles()["persona/PERSONA_PROFILE.md"];
  const edited = source.replace(/^- occupation_style: .*/m, "- occupation_style: 茶师 <!-- PRIVATE -->").replace("## Identity", [
    "## Identity", "<!--", "- base_environment: HIDDEN", "## Soul", "-->",
    "<!-- - routine_context: -->", "  - occupation_style: HIDDEN",
    "MALFORMED_PRIVATE_LINE", "```yaml", "PRIVATE_YAML", "```",
  ].join("\r\n"));
  const result = validateProfile(edited, "legacy");
  assert.deepEqual(result.errors, []);
  assert.equal(result.contract.identity.occupation_style, "茶师");
  assert.equal(result.parseWarnings.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /HIDDEN|PRIVATE/);
  assert.doesNotMatch(renderPersonaProfileMarkdown(result.contract), /HIDDEN|PRIVATE/);
  for (const suffix of [
    "<!-- unclosed\n- occupation_style: HIDDEN",
    "<!-- outer\n<!-- inner -->\n- occupation_style: HIDDEN\n-->",
    "- occupation_<!-- split -->style: HIDDEN",
    "-->\n- occupation_style: HIDDEN",
  ]) {
    const invalid = source + "\n" + suffix;
    const parsed = parsePersonaProfileMarkdown(invalid);
    assert.equal(parsed.found, false);
    assert.deepEqual(parsed.sections, {});
    assert.deepEqual(parsed.parse_warnings, ["Ambiguous profile comment"]);
    assert.ok(validateProfile(invalid, "legacy").errors.length > 0);
  }
});

test("legacy adoption cannot override a visible version through a second fenced declaration", () => {
  const { validateProfile } = require("../dist/src/quality/profile_validation.js");
  const source = buildValidDraftFiles()["persona/PERSONA_PROFILE.md"];
  const edited = source.replace("## Meta", "## Meta\n- schema_version: 7.0")
    .replace("- schema_version: 1.0", "```yaml\nschema_version: 1.0\n```");
  assert.ok(validateProfile(edited, "legacy").errors.includes("Duplicate profile keys or sections"));
});

test("shared profile and identity accept one MiB of UTF-8 and reject one byte more", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zy-file-limit-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ["persona/PERSONA_PROFILE.md", "IDENTITY.md"]) {
    const text = "茶" + " ".repeat(1024 * 1024 - Buffer.byteLength("茶"));
    replaceTarget(dir, name, {}, text);
    const current = readTarget(dir, name);
    assert.equal(current.text, text);
    assert.throws(() => replaceTarget(dir, name, current, text + " "), /size limit/);
    fs.appendFileSync(path.join(dir, name), " ");
    assert.throws(() => readTarget(dir, name), /size limit/);
  }
});

test("long malformed bullet spacing does not mask a later bold field or a colon in its value", () => {
  const spaces = " ".repeat(384 * 1024);
  const parsed = parsePersonaProfileMarkdown([
    "## Identity", "-" + spaces + "malformed", "*" + spaces + "**occupation_style:** Studio: 画师",
  ].join("\n"));
  assert.equal(parsed.sections.identity.occupation_style, "Studio: 画师");
  assert.deepEqual(parsed.parse_warnings, ['Ignored malformed line in section "identity"']);
});

test("shared PERSONA_PROFILE.md golden conformance fixture parses bold keys, star bullets, inline arrays, YAML fences, and rhythm JSON", () => {
  const golden = JSON.parse(
    fs.readFileSync(new URL("./fixtures/persona-profile-golden.json", import.meta.url), "utf8"),
  );
  const parsed = parsePersonaProfileMarkdown(golden.markdown);
  assert.deepEqual(parsed.parse_warnings, []);
  const contract = buildPersonaContractFromProfile(parsed);
  const exp = golden.expected;
  assert.doesNotMatch(JSON.stringify(contract), /HIDDEN/);

  assert.equal(contract.identity.home_city, exp.home_city);
  assert.equal(contract.identity.home_city_id, exp.home_city_id);
  assert.equal(contract.identity.home_timezone, exp.home_timezone);
  assert.equal(contract.rich.display_name, exp.display_name);
  assert.equal(contract.identity.occupation_style, exp.occupation_style);
  assert.equal(contract.identity.base_environment, exp.base_environment);
  assert.deepEqual(contract.identity.common_zones, exp.common_zones);
  assert.equal(contract.soul.aesthetic_bias, exp.aesthetic_bias);
  assert.equal(contract.soul.closeness_preference, exp.closeness_preference);
  assert.deepEqual(contract.memory.long_term_habits, exp.long_term_habits);
  assert.deepEqual(contract.rhythm.evening_bias, exp.evening_bias);
  assert.deepEqual(contract.world_rhythm_constraints.sleep, exp.sleep_window);
  assert.equal(contract.appearance.default_home_style, exp.default_home_style);
  assert.equal(contract.appearance.default_outing_style, exp.default_outing_style);
  assert.deepEqual(contract.appearance.style_constraints, exp.style_constraints);
  assert.deepEqual(contract.scene.plausible_locations, exp.plausible_locations);
});


test("the regular write set excludes external memory", () => {
  assert.deepEqual(WORKSPACE_TARGET_PATHS, ["persona/PERSONA_PROFILE.md", "SOUL.md", "USER.md", "IDENTITY.md"]);
});

test("BOM, line endings, comments, examples and arbitrary external fields survive scoped edits", () => {
  const external = [
    "# IDENTITY.md - Who Am I?", "", "~~~yaml", "- Name: example", "~~~",
    "<!--", "- Name: secret", "-->", "> - Name: quoted", "    - Name: sample",
    "- Avatar: ://invalid", "- Avatar: not/found", "- Custom: value  ", "",
  ].join("\r\n");
  const original = "\uFEFF" + external + "* **Name:** Iris\r\n";
  const card = patchIdentityManagedFields(original, { name: "Éloïse" });
  assert.equal(card, "\uFEFF" + external + "- Name: Éloïse\r\n");
  assert.equal(patchIdentityManagedFields(card, { name: "Éloïse" }), card);
  assert.deepEqual(extractIdentityFields(card), { name: "Éloïse" });
  const user = patchUser(original, { fields: { name: "Yu", call_them: "U" } });
  assert.ok(user.startsWith("\uFEFF"));
  assert.ok(user.includes(external));
  assert.equal(patchUser(user, { fields: { name: "Yu", call_them: "U" } }), user);
  assert.throws(() => patchIdentityManagedFields(original + "- Name: More", { name: "A" }));
  assert.throws(() => patchUser(original + "- Name: More", { fields: { name: "A" } }));
  assert.throws(() => patchUser("- Name: me <!-- old -->", { fields: { name: "A" } }));
});

test("independent field edits and explicit clearing leave unselected fields and opaque children intact", () => {
  const before = "\uFEFF- Name: Jo\r\n- Support reception mode:\r\n  - pacing: slow\r\n  - x.vendor:  保留 \r\n  - expressiveness: low\r\n- Notes: 朋友\r\n  - 原文  \r\n";
  const after = patchUser(before, { fields: { name: null, pacing: "fast" } });
  assert.equal(after, before.replace("Name: Jo", "Name:").replace("pacing: slow", "pacing: fast"));
  assert.equal(patchUser(after, { fields: {} }), after);
  assert.equal(patchUser(after, { fields: { pacing: null } }), after.replace("  - pacing: fast\r\n", ""));
  for (const malformed of ["  - version: 2", "  - pacing: fast", "  - version: 1\n  - version: 1"]) {
    assert.throws(() => patchUser("- Support reception mode:\n  - pacing: slow\n" + malformed, { fields: { pacing: "medium" } }));
  }
});

test("Notes append has a count, is idempotent, and does not retain the existing body", () => {
  for (const before of ["- Notes: 已有", "- Notes:\n  - 已有\n  - 私有信息\n\n# Custom\n"]) {
    const duplicate = planUserUpdate(before, {}, "已有");
    assert.equal(patchUser(before, duplicate), before);
    for (const update of [planUserUpdate(before, {}, "新增"), planUserUpdate(before, {}, "已有", true)]) {
      assert.ok(!JSON.stringify(update).includes("私有信息"));
      const next = patchUser(before, update);
      assert.equal(inspectUser(next).count(update.append.value), update.append.expected);
      assert.equal(patchUser(next, update), next);
    }
  }
  const limit = " ".repeat(MAX_USER_MD_BYTES);
  assert.equal(patchUser(limit, { fields: {} }), limit);
  assert.throws(() => patchUser(limit, planUserUpdate(limit, {}, "增")), /256 KiB/);
});

test("safe replacement compares the observed file identity and byte content before rename", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v3-write-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const name = "USER.md";
  const target = path.join(dir, name);
  fs.writeFileSync(target, "old");
  const file = readTarget(dir, name);
  fs.writeFileSync(target, "user");
  assert.throws(() => replaceTarget(dir, name, file, "new"), /Concurrent/);
  assert.equal(fs.readFileSync(target, "utf8"), "user");
  assert.deepEqual(fs.readdirSync(dir), [name]);
  assert.throws(() => readTarget(dir, "../USER.md"), /Unknown/);
});
