import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { parseSupportReceptionBlock, SUPPORT_MODE_ORDER, SUPPORT_MODE_VALUES } = require("../dist/src/contracts/support_reception.js");
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const protocol = "docs/protocols/interaction-preferences/v1/";

test("the v1 snapshot digest is frozen and Step 6 documents all five canonical support fields", () => {
  const digest = createHash("sha256").update(read(protocol + "SHA256SUMS.txt")).digest("hex");
  assert.equal(digest, "15b57c0a07f0fc2c614fe68a4b69aa8d934d10e0a5f42f69971e05355f916261");
  const { properties } = JSON.parse(read(protocol + "schema.json"));
  const { version, ...fields } = properties;
  assert.equal(version.const, 1);
  assert.deepEqual(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.enum])),
    SUPPORT_MODE_VALUES);

  const flow = read("references/protocols/initialization-flow.md");
  const answers = flow.split("## Step 6")[1].split("## Step 7")[0];
  const rows = answers.split("\n").filter(row => /^\|\s*\d+\s*\|/.test(row));
  const documented = rows.map(row => [...row.matchAll(/`([a-z_]+)`/g)].map(match => match[1]));
  assert.deepEqual(documented, SUPPORT_MODE_ORDER.map(field => [field, ...SUPPORT_MODE_VALUES[field]]));
});

test("the first edit from both READMEs and the integration guide works in a workspace", () => {
  const minimal = read(protocol + "examples/minimal.md");
  for (const file of ["README.md", "README_ZH.md", protocol + "guide.zh-CN.md"]) {
    const sample = read(file).match(/^```markdown\n(- Support reception mode:\n[\s\S]*?)^```/m)?.[1];
    assert.equal(sample, minimal, file);
    const user = "# USER\n- Pronouns: they\n" + sample + "- Notes: example\n";
    assert.deepEqual(parseSupportReceptionBlock(user).preferences, { closeness_preference: "reserved" }, file);
  }
});

// Only read fenced data. Do not execute anything from the documentation.
function draftExample() {
  const template = read("references/runtime-context/template-pack.md");
  const blocks = [...template.matchAll(/^```markdown\n([\s\S]*?)^```/gm)].map(([, text]) => text);
  function one(prefix, required) {
    const samples = blocks.filter(text => text.startsWith(prefix) && text.includes(required));
    assert.equal(samples.length, 1, "Expected one complete example for " + prefix + " / " + required);
    return samples[0];
  }
  return {
    "persona/PERSONA_PROFILE.md": one("# PERSONA_PROFILE", "- display_name: Stella"),
    "IDENTITY.md": one("- Name:", "- Creature:"),
    "USER.md": one("- Name:", "- Support reception mode:"),
    "SOUL.md": one("# SOUL.md", "## Base Directives"),
  };
}

test("four documented outputs agree with the real target set and keep preferences in USER", () => {
  const { WORKSPACE_TARGET_PATHS } = require("../dist/src/types/persona_contract.js");
  const { extractIdentityFields } = require("../dist/src/profile/identity_card.js");
  const { inspectUser } = require("../dist/src/profile/user_file.js");
  const files = draftExample();
  assert.deepEqual(Object.keys(files).sort(), [...WORKSPACE_TARGET_PATHS].sort());
  assert.equal(Object.keys(extractIdentityFields(files["IDENTITY.md"])).length, 11);
  assert.ok(files["USER.md"].includes(read(protocol + "examples/complete.md")));
  const { fields } = inspectUser(files["USER.md"]);
  for (const key of SUPPORT_MODE_ORDER) {
    assert.equal(typeof fields[key], "string");
    assert.ok(!files["persona/PERSONA_PROFILE.md"].includes(key));
    assert.ok(!files["SOUL.md"].includes(key));
  }
  assert.ok(!read("references/runtime-context/template-pack.md").includes("PERSONA-SKILL:MEMORY"));
});

test("the published profile round-trips through the draft validator and managed export", () => {
  const { validateProfile } = require("../dist/src/quality/profile_validation.js");
  const { renderPersonaProfileMarkdown } = require("../dist/src/profile/profile_markdown.js");
  const example = draftExample()["persona/PERSONA_PROFILE.md"];
  const { contract, errors, parseWarnings } = validateProfile(example, "draft");
  assert.deepEqual(errors, []);
  assert.deepEqual(parseWarnings, []);
  assert.equal(contract.rich.display_name, "Stella");
  assert.match(contract.identity.occupation_style, /社区展览策划/);
  assert.equal(contract.identity.common_zones.length, 3);
  assert.equal(contract.soul.closeness_preference, undefined);
  assert.equal(contract.world_rhythm_constraints.work_or_study.ranges.length, 2);
  const schedule = read("references/runtime-context/persona-profile-consumption-guide.md")
    .match(/^- world_rhythm_constraints: (.+)$/m)?.[1];
  assert.deepEqual(JSON.parse(schedule), contract.world_rhythm_constraints);
  const result = validateProfile(renderPersonaProfileMarkdown(contract), "draft");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.contract, contract);
});
