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
const {
  atomicWriteTextFile,
  inspectWorkspaceFiles,
  planInitialization,
  writeInitializationTarget,
  writeProfile,
  writeRelocation,
} = require("../dist/src/profile/workspace_files.js");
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
  t.mock.method(fs, "rmSync", (file, options) => {
    if (file === staged) throw cleanupError;
    return remove(file, options);
  });
  assert.throws(() => atomicWriteTextFile(target, "draft"), (error) => {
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
    name: "Clara",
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

test("Initialization and evolution projections keep MEMORY/USER/SOUL unlocked", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-files-"));
  try {
    const files = buildValidDraftFiles();
    const contract = buildPersonaContractFromProfile(
      parsePersonaProfileMarkdown(files["persona/PERSONA_PROFILE.md"]),
    );

    // Pre-existing Avatar in IDENTITY.md before initialization
    fs.writeFileSync(
      path.join(tmpDir, "IDENTITY.md"),
      "- Avatar: avatars/preexisting.png\n- AvatarsDir: avatars/\n",
      "utf8",
    );

    files["IDENTITY.md"] += "- Avatar: {avatar image path}\n";
    const plan = planInitialization(tmpDir, files, "init", { session_key: "test", id: "1" });
    const record = { contract, revision: 1, updated_at: "2026-12-26T00:00:00.000Z" };
    assert.equal(plan.remaining.length, 5);
    for (const target of plan.remaining) {
      writeInitializationTarget(tmpDir, target, record, {
        profile_text: files["persona/PERSONA_PROFILE.md"],
        soul_text: files["SOUL.md"],
        memory_text: files["MEMORY.md"],
      }, plan);
    }
    assert.doesNotMatch(fs.readFileSync(path.join(tmpDir, "IDENTITY.md"), "utf8"), /avatar image path/);
    assert.match(
      fs.readFileSync(path.join(tmpDir, "IDENTITY.md"), "utf8"),
      /^- Avatar: avatars\/preexisting\.png$/m,
    );

    // Simulate OpenClaw agent editing MEMORY.md & USER.md
    fs.appendFileSync(path.join(tmpDir, "MEMORY.md"), "\n- Agent note\n", "utf8");
    const memoryBefore = fs.readFileSync(path.join(tmpDir, "MEMORY.md"), "utf8");

    // Relocation sync touches only PERSONA_PROFILE.md and IDENTITY.md
    const updatedContract = structuredClone(contract);
    updatedContract.identity.home_city = "东京";
    updatedContract.identity.home_timezone = "Asia/Tokyo";
    writeProfile(tmpDir, { contract: updatedContract, revision: 2, updated_at: "2026-12-26T01:00:00.000Z" });
    writeRelocation(tmpDir, { type: "relocation", city: "东京", timezone: "Asia/Tokyo" });
    assert.match(fs.readFileSync(path.join(tmpDir, "persona/PERSONA_PROFILE.md"), "utf8"), /revision: 2/);
    assert.match(fs.readFileSync(path.join(tmpDir, "IDENTITY.md"), "utf8"), /^- City: 东京$/m);
    assert.match(fs.readFileSync(path.join(tmpDir, "IDENTITY.md"), "utf8"), /^- Home Timezone: Asia\/Tokyo$/m);
    assert.match(
      fs.readFileSync(path.join(tmpDir, "IDENTITY.md"), "utf8"),
      /^- Avatar: avatars\/preexisting\.png$/m,
    );
    assert.equal(fs.readFileSync(path.join(tmpDir, "MEMORY.md"), "utf8"), memoryBefore);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Avatar fields are opaque user data even when the draft includes a non-empty or placeholder value", () => {
  const external = "* **Avatar:**  ./my  photo.png  \r\n- AvatarsDir: ./extras\r\n- Avatar:\r\n";
  assert.throws(() => patchIdentityRelocation(external, { city: "杭州\n- Avatar: injected.png" }), /multiline/);
  assert.throws(() => patchIdentityManagedFields(external, { vibe: "calm\r- Avatar: injected.png" }), /multiline/);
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

test("R03 USER.md targeted patching preserves existing Notes and extra user sections while updating managed scalars and support mode", () => {
  const { patchUserManagedFields } = require("../dist/src/profile/user_file.js");
  const existing = [
    "# USER.md - About Your Human",
    "",
    "- Name: OldLin",
    "- What to call them: OldLin",
    "- Pronouns: he/him",
    "- Timezone: Asia/Shanghai",
    "- Support reception mode:",
    "  - closeness_preference: proactive",
    "- Notes:",
    "  - Career: 后端架构师，周三通常有发布窗口",
    "  - Braces: 周五晚上去复诊调整牙套",
    "  - Communication pitfalls: 讨厌空洞安抚",
    "",
    "## Custom Personal Section",
    "- Coffee: 浅烘手冲",
    "",
  ].join("\n");

  const draft = [
    "- Name: Lin",
    "- What to call them: Lin",
    "- Pronouns: he/him",
    "- Timezone: Asia/Tokyo",
    "- Support reception mode:",
    "  - expressiveness: low",
    "  - pacing: slow",
    "  - closeness_preference: reserved",
    "  - emotional_intensity_tolerance: low",
    "  - first_need_when_distressed: clarity_first",
    "- Notes:",
    "  - New note: 偏好短句",
    "",
  ].join("\n");

  const patched = patchUserManagedFields(existing, draft);
  assert.ok(patched.startsWith("- Name: Lin\n"), patched);
  assert.doesNotMatch(patched, /# USER\.md - About Your Human/);
  assert.match(patched, /^- Timezone: Asia\/Tokyo$/m);
  assert.match(patched, /  - closeness_preference: reserved/);
  assert.doesNotMatch(patched, /closeness_preference: proactive/);
  assert.match(patched, /Career: 后端架构师，周三通常有发布窗口/);
  assert.match(patched, /Braces: 周五晚上去复诊调整牙套/);
  assert.match(patched, /Communication pitfalls: 讨厌空洞安抚/);
  assert.match(patched, /New note: 偏好短句/);
  assert.match(patched, /## Custom Personal Section\n- Coffee: 浅烘手冲/);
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

test("R05 IDENTITY.md targeted patching strips legacy heading and blank line with zero leading blank line while preserving Avatar and Appearance", () => {
  const existing = [
    "# IDENTITY.md - Who Am I?",
    "",
    "- Name: OldName",
    "- Creature: 旧身份",
    "- Avatar: avatars/custom.png",
    "- **Appearance:** 黑色短发，常穿灰蓝风衣",
    "- Age: 25",
    "- City: 上海",
    "",
  ].join("\n");

  const patched = patchIdentityManagedFields(existing, {
    name: "Clara",
    creature: "装帧师",
    vibe: "沉静利落",
    emoji: "📖",
    age: "30",
    gender: "Female",
    city: "杭州",
    homeCountry: "中国",
    homeTimezone: "Asia/Shanghai",
    language: "中文",
    mbti: "INFJ",
  });

  assert.ok(patched.startsWith("- Name: Clara\n"), `Expected line 1 to start with '- Name: Clara', got:\n${patched}`);
  assert.doesNotMatch(patched, /# IDENTITY\.md - Who Am I\?/);
  assert.match(patched, /^- Avatar: avatars\/custom\.png$/m);
  assert.match(patched, /^- \*\*Appearance:\*\* 黑色短发，常穿灰蓝风衣$/m);
  assert.match(patched, /^- City: 杭州$/m);

  // Leading blank lines without legacy heading are also stripped on managed field patching
  const withLeadingBlanks = "\n\n- Name: OldName\n- Avatar: avatars/custom.png\n";
  const cleaned = patchIdentityManagedFields(withLeadingBlanks, { name: "Clara" });
  assert.ok(cleaned.startsWith("- Name: Clara\n"), `Expected no leading blank lines, got:\n${cleaned}`);
});

test("R14 patchUserManagedFields custom section spacing/idempotency, 256 KiB cap, and inspectWorkspaceFiles policies", (t) => {
  const { patchUserManagedFields } = require("../dist/src/profile/user_file.js");
  const draft = [
    "- Name: Lin",
    "- What to call them: Lin",
    "- Pronouns: they/them",
    "- Timezone: Asia/Shanghai",
  ].join("\n");

  // 1. Leading blank lines + custom ## Custom Section -> single blank line separator & idempotent
  const existing = "\n\n- Name: OldLin\n\n## Custom Section\n- Coffee: light roast\n";
  const once = patchUserManagedFields(existing, draft);
  assert.ok(once.startsWith("- Name: Lin\n"), once);
  assert.match(once, /- Timezone: Asia\/Shanghai\n\n## Custom Section\n- Coffee: light roast\n$/);
  assert.equal(patchUserManagedFields(once, draft), once);

  // 2. Exceeding MAX_USER_MD_BYTES (256 KiB) throws
  const oversized = `- Notes:\n  - ${"x".repeat(MAX_USER_MD_BYTES)}\n`;
  assert.throws(() => patchUserManagedFields(oversized, draft), /256 KiB/);

  // 3. inspectWorkspaceFiles policies match targeted patching contracts
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-r14-inspect-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inspected = inspectWorkspaceFiles(dir);
  const policyByPath = Object.fromEntries(inspected.map((entry) => [entry.path, entry.policy]));
  assert.deepEqual(policyByPath, {
    "persona/PERSONA_PROFILE.md": "managed_export",
    "IDENTITY.md": "managed_fields_only",
    "USER.md": "managed_fields_only",
    "MEMORY.md": "managed_block_only",
    "SOUL.md": "unlocked_seed",
  });
});

test("R17 patchUserManagedFields deduplicates inline vs multiline Notes in both directions and is strictly idempotent", () => {
  const { patchUserManagedFields } = require("../dist/src/profile/user_file.js");
  const baseHeader = [
    "- Name: Lin",
    "- What to call them: Lin",
    "- Pronouns: he/him",
    "- Timezone: Asia/Shanghai",
  ].join("\n");

  // 1. Existing multiline Notes + draft inline Notes with same item -> no duplicate, idempotent
  const existingMulti = `${baseHeader}\n- Notes:\n  - 偏好短句\n`;
  const draftInlineSame = `${baseHeader}\n- Notes: 偏好短句\n`;
  const merged1 = patchUserManagedFields(existingMulti, draftInlineSame);
  assert.equal((merged1.match(/偏好短句/g) ?? []).length, 1, merged1);
  assert.equal(patchUserManagedFields(merged1, draftInlineSame), merged1);

  // 2. Existing multiline Notes + draft inline new note -> added once, second pass idempotent
  const draftInlineNew = `${baseHeader}\n- Notes: 讨厌空洞安抚\n`;
  const merged2 = patchUserManagedFields(existingMulti, draftInlineNew);
  assert.equal((merged2.match(/讨厌空洞安抚/g) ?? []).length, 1, merged2);
  assert.equal(patchUserManagedFields(merged2, draftInlineNew), merged2);

  // 3. Existing inline Notes + draft multiline Notes with same item -> no duplicate, idempotent
  const existingInline = `${baseHeader}\n- Notes: 偏好短句\n`;
  const draftMultiSame = `${baseHeader}\n- Notes:\n  - 偏好短句\n  - 新增边界\n`;
  const merged3 = patchUserManagedFields(existingInline, draftMultiSame);
  assert.equal((merged3.match(/偏好短句/g) ?? []).length, 1, merged3);
  assert.equal((merged3.match(/新增边界/g) ?? []).length, 1, merged3);
  assert.equal(patchUserManagedFields(merged3, draftMultiSame), merged3);
});

test("shared PERSONA_PROFILE.md golden conformance fixture parses bold keys, star bullets, inline arrays, YAML fences, and rhythm JSON", () => {
  const golden = JSON.parse(
    fs.readFileSync(new URL("./fixtures/persona-profile-golden.json", import.meta.url), "utf8"),
  );
  const parsed = parsePersonaProfileMarkdown(golden.markdown);
  assert.deepEqual(parsed.parse_warnings, []);
  const contract = buildPersonaContractFromProfile(parsed);
  const exp = golden.expected;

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
