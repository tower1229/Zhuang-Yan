import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { parseSupportReceptionBlock, SUPPORT_MODE_VALUES } = require("../dist/src/contracts/support_reception.js");
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const protocol = "docs/protocols/interaction-preferences/v1/";

test("the v1 snapshot still supports five keys, new menus only elicit four", () => {
  const digest = createHash("sha256").update(read(protocol + "SHA256SUMS.txt")).digest("hex");
  assert.equal(digest, "26448f91a8626630bb8d8483c1ab759a873edbfe4d773ce85eea4593318bf4a7");
  const { properties } = JSON.parse(read(protocol + "schema.json"));
  const { version, ...fields } = properties;
  assert.equal(version.const, 1);
  assert.deepEqual(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.enum])),
    SUPPORT_MODE_VALUES);

  const flow = read("references/protocols/initialization-flow.md");
  const answers = flow.split("## Step 6")[1].split("## Step 7")[0];
  const rows = answers.split("\n").filter(row => /^\|\s*\d+\s*\|/.test(row));
  const documented = rows.map(row => [...row.matchAll(/`([a-z_]+)`/g)].map(match => match[1]));
  const choices = JSON.parse(read("references/protocols/choices.json"));
  assert.deepEqual(documented, Object.keys(choices.questions).map(field => [field, ...SUPPORT_MODE_VALUES[field]]));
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
    "MEMORY.md": one("<!-- PERSONA-SKILL:MEMORY:BEGIN -->", "## 4. Stable Shared Context"),
  };
}

test("the five documented files pass the real draft gate and project only the legacy preference", async () => {
  const { runPersonaQualityGate } = require("../dist/src/quality/quality_gate.js");
  const files = draftExample();
  assert.ok(files["USER.md"].includes(read(protocol + "examples/complete.md")));
  const result = await runPersonaQualityGate({ files });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.contract.soul.closeness_preference, "reserved");
  for (const key of Object.keys(SUPPORT_MODE_VALUES)) {
    if (key !== "closeness_preference") assert.equal(Object.hasOwn(result.contract.soul, key), false);
  }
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
