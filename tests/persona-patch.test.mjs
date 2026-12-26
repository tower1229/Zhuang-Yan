import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  computePatchDigest,
  stableJson,
  validatePersonaPatchV1,
  validateWorldRhythmConstraints,
} = require("../dist/src/contracts/patch_validator.js");

test("patch fields cannot add extra identity or profile lines", () => {
  for (const patch of [
    { type: "relocation", city: "杭州\n- Avatar: new.png" },
    { type: "relocation", city: "杭州", country: "中国\r- Avatar: new.png" },
    { type: "career_change", occupation_style: "artist\r\n- display_name: new" },
    { type: "durable_habit_change", long_term_habits_add: ["reading\n- Avatar: new.png"] },
  ]) {
    assert.equal(validatePersonaPatchV1(patch).ok, false);
  }
});

test("patch normalization, byte-level digest, strict additionalProperties: false, and empty/invalid field rejections", () => {
  // Trim + dedupe first-occurrence + omit empty scalars & empty arrays -> identical digest to canonical patch
  const messy = validatePersonaPatchV1({
    type: "appearance_style_shift",
    default_home_style: "  棉麻居家服  ",
    default_outing_style: "   ",
    aesthetic_bias: "",
    style_constraints_add: ["  柔和色系 ", "自然光线", "柔和色系", "   "],
    style_constraints_remove: ["  "],
  });
  assert.equal(messy.ok, true);
  assert.deepEqual(messy.patch, {
    type: "appearance_style_shift",
    default_home_style: "棉麻居家服",
    style_constraints_add: ["柔和色系", "自然光线"],
  });
  assert.equal(
    stableJson(messy.patch),
    '{"default_home_style":"棉麻居家服","style_constraints_add":["柔和色系","自然光线"],"type":"appearance_style_shift"}',
  );
  assert.equal(messy.digest, computePatchDigest(messy.patch));

  // Empty / whitespace-only new-domain patches are rejected
  for (const emptyPatch of [
    { type: "appearance_style_shift" },
    { type: "appearance_style_shift", default_home_style: "  ", style_constraints_add: [" "] },
    { type: "living_environment_change", base_environment: "", common_zones_add: [] },
    { type: "durable_habit_change", long_term_habits_add: ["", "   "] },
  ]) {
    const res = validatePersonaPatchV1(emptyPatch);
    assert.equal(res.ok, false, `Expected rejection for ${JSON.stringify(emptyPatch)}`);
  }

  // Unknown fields (additionalProperties: false) rejected across all 3 new domains
  for (const extraFieldPatch of [
    { type: "appearance_style_shift", default_home_style: "a", extra: 1 },
    { type: "living_environment_change", base_environment: "b", foo: "bar" },
    { type: "durable_habit_change", long_term_habits_add: ["c"], unknown: [] },
  ]) {
    const res = validatePersonaPatchV1(extraFieldPatch);
    assert.equal(res.ok, false);
    assert.match(res.reason, /unsupported fields/);
  }

  // Non-string array elements or non-array fields rejected
  assert.equal(
    validatePersonaPatchV1({ type: "durable_habit_change", long_term_habits_add: ["ok", 123] }).ok,
    false,
  );
  assert.equal(
    validatePersonaPatchV1({ type: "living_environment_change", common_zones_add: "not-an-array" }).ok,
    false,
  );
  assert.equal(
    validatePersonaPatchV1({ type: "appearance_style_shift", aesthetic_bias: 42 }).ok,
    false,
  );
});

test("validateWorldRhythmConstraints rejects empty objects, invalid times, start===end, >3 ranges, and unsupported keys", () => {
  assert.equal(validateWorldRhythmConstraints({}).ok, false);
  assert.equal(validateWorldRhythmConstraints(null).ok, false);
  assert.equal(validateWorldRhythmConstraints({ sleep: { start: "25:00", end: "08:00" } }).ok, false);
  assert.equal(validateWorldRhythmConstraints({ sleep: { start: "08:00", end: "08:00" } }).ok, false);
  assert.equal(
    validateWorldRhythmConstraints({
      work_or_study: [
        { start: "09:00", end: "10:00" },
        { start: "11:00", end: "12:00" },
        { start: "13:00", end: "14:00" },
        { start: "15:00", end: "16:00" },
      ],
    }).ok,
    false,
  );
  for (const legacyKey of ["meals", "commute", "social_or_leisure"]) {
    const res = validateWorldRhythmConstraints({ [legacyKey]: { start: "12:00", end: "13:00" } });
    assert.equal(res.ok, false, `Expected unsupported key "${legacyKey}" to be rejected`);
  }
});

test("the original patch API protects required lists and allows optional lists to empty", () => {
  const { applyPersonaPatchToContract } = require("../dist/src/contracts/patch_validator.js");
  const { emptyPersonaContract } = require("../dist/src/types/persona_contract.js");
  const contract = emptyPersonaContract();
  contract.identity.common_zones = ["home"];
  contract.memory.long_term_habits = ["reading"];
  assert.throws(() => applyPersonaPatchToContract(contract, {
    type: "living_environment_change", common_zones_remove: ["home"],
  }), /common_zones/);
  const updated = applyPersonaPatchToContract(contract, {
    type: "durable_habit_change", long_term_habits_remove: ["reading"],
  });
  assert.deepEqual(updated.memory.long_term_habits, []);
  assert.deepEqual(contract.memory.long_term_habits, ["reading"]);
  assert.deepEqual(contract.identity.common_zones, ["home"]);
});
