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
const { patchIdentityManagedFields } = require("../dist/src/profile/identity_card.js");
const {
  isWorkspaceAvatarMissing,
  syncEvolutionWorkspaceFiles,
  writeInitializationWorkspaceFiles,
} = require("../dist/src/profile/workspace_files.js");
const { buildValidDraftFiles } = await import("./helpers/persona-draft-fixture.mjs");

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

test("writeInitializationWorkspaceFiles and syncEvolutionWorkspaceFiles keep MEMORY/USER/SOUL unlocked", () => {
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

    const written = writeInitializationWorkspaceFiles({
      workspaceDir: tmpDir,
      files,
      contract,
      revision: 1,
      updatedAt: "2026-12-26T00:00:00.000Z",
    });
    assert.equal(written.length, 5);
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
    const synced = syncEvolutionWorkspaceFiles({
      workspaceDir: tmpDir,
      contract: updatedContract,
      patch: { type: "relocation", city: "东京", timezone: "Asia/Tokyo" },
      revision: 2,
      updatedAt: "2026-12-26T01:00:00.000Z",
    });
    assert.deepEqual(synced, ["persona/PERSONA_PROFILE.md", "IDENTITY.md"]);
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

test("isWorkspaceAvatarMissing distinguishes missing, placeholder, broken local path, valid local file, and HTTPS URL", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-avatar-"));
  try {
    assert.equal(isWorkspaceAvatarMissing(tmpDir, "- Name: Iris\n- Avatar:\n"), true);
    assert.equal(isWorkspaceAvatarMissing(tmpDir, "- Name: Iris\n- Avatar: {avatar}\n"), true);
    assert.equal(isWorkspaceAvatarMissing(tmpDir, "- Name: Iris\n- Avatar: <path>\n"), true);
    assert.equal(isWorkspaceAvatarMissing(tmpDir, "- Name: Iris\n- Avatar: assets/missing.png\n"), true);
    assert.equal(
      isWorkspaceAvatarMissing(tmpDir, "- Name: Iris\n- Avatar: https://example.com/iris.png\n"),
      false,
    );

    fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "assets", "iris.png"), "png", "utf8");
    assert.equal(isWorkspaceAvatarMissing(tmpDir, "- Name: Iris\n- Avatar: assets/iris.png\n"), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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
