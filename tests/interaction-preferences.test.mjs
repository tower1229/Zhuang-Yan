import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fromBlock } from "../docs/protocols/interaction-preferences/v1/examples/portable.mjs";
import { completeInterview, withSample } from "./helpers/interview.mjs";
import { buildRebuildDraftFiles, buildValidDraftFiles } from "./helpers/persona-draft-fixture.mjs";
import { fixture } from "./helpers/runtime-fixture.mjs";

const require = createRequire(import.meta.url);
const { parseSupportReceptionBlock, SUPPORT_MODE_ORDER, SUPPORT_MODE_VALUES } =
  require("../dist/src/contracts/support_reception.js");
const { buildInteractionGuidance } = require("../dist/src/contracts/interaction_guidance.js");
const { draftingBrief } = require("../dist/src/interview/drafting.js");
const { readWorkspaceUser } = require("../dist/src/profile/workspace_files.js");
const { runPersonaQualityGate } = require("../dist/src/quality/quality_gate.js");
const root = fileURLToPath(new URL("../", import.meta.url));
const protocol = new URL("../docs/protocols/interaction-preferences/v1/", import.meta.url);
const read = (name) => JSON.parse(fs.readFileSync(new URL(name, protocol), "utf8"));
const vectors = read("conformance/cases.json");

test("C01–C08 OpenClaw binding tracks the public v1 domain and all Markdown vectors", () => {
  const { version, ...fields } = read("schema.json").properties;
  assert.equal(version.const, 1);
  assert.deepEqual(SUPPORT_MODE_ORDER, Object.keys(fields));
  for (const [field, spec] of Object.entries(fields)) assert.deepEqual(SUPPORT_MODE_VALUES[field], spec.enum);
  for (const { id, format, input, expected, diagnostic } of vectors) {
    if (format !== "markdown") continue;
    assert.deepEqual(parseSupportReceptionBlock(input), { preferences: expected, diagnostic }, id);
  }
});

test("duplicate spellings cannot restore a field, and hidden headings never become support rules", () => {
  const header = "- Support reception mode:";
  const mixed = [
    "A note <!--", header, "  - expressiveness: high", "-->",
    "````text", "```", header, "  - expressiveness: medium", "````",
    header, "  - pacing: fast", "\t- PACING : slow", "  - pacing: medium",
    "  - expressiveness: high", "  - __proto__: low", "  - constructor: low", "- Notes:", "  - pacing: slow",
  ].join("\n");
  assert.deepEqual(parseSupportReceptionBlock(mixed), {
    preferences: { expressiveness: "high" }, diagnostic: "duplicate_field",
  });
  const malformed = header + "\n  - pacing: fast\n  - version: 2 <!-- unsupported -->";
  assert.deepEqual(parseSupportReceptionBlock(malformed), { preferences: {}, diagnostic: "invalid_version" });
  const extension = header + "\n  - closeness_preference: proactive\n  - x.vendor: value\n  - version: 2";
  assert.deepEqual(parseSupportReceptionBlock(extension), { preferences: {}, diagnostic: "invalid_version" });
  assert.deepEqual(parseSupportReceptionBlock(header + "\n  - pacing: fast\u00a0\n  - expressiveness: high"),
    { preferences: { expressiveness: "high" }, diagnostic: "invalid_field" });
  assert.deepEqual(buildInteractionGuidance({ pacing: "constructor", extra: "SECRET", expressiveness: "high" }),
    buildInteractionGuidance({ expressiveness: "high" }));
});

test("C08 USER projection and private reads enforce the same UTF-8 byte limit", async (t) => {
  const { workspaceDir, file } = fixture(t);
  const files = buildValidDraftFiles();
  const limit = 256 * 1024;
  const exact = files["USER.md"] + " ".repeat(limit - Buffer.byteLength(files["USER.md"]));
  fs.writeFileSync(file("USER.md"), exact);
  assert.equal(readWorkspaceUser(workspaceDir).status, "ok");
  const large = exact.slice(0, -1) + "颜";
  fs.writeFileSync(file("USER.md"), large);
  assert.deepEqual(readWorkspaceUser(workspaceDir), { status: "read_error" });
  const report = await runPersonaQualityGate({ files: { ...files, "USER.md": large } });
  assert.ok(!report.ok && report.errors.some(error => error.includes("256 KiB")));
});

test("C07–C08 bounded USER reads distinguish absence, errors and linked files", (t) => {
  const { workspaceDir, file } = fixture(t);
  const other = fixture(t);
  assert.deepEqual(readWorkspaceUser(workspaceDir), { status: "missing" });
  for (const { id, format, input, expected } of vectors) {
    if (format !== "workspace" || !input) continue;
    fs.writeFileSync(file("USER.md"), input);
    const user = readWorkspaceUser(workspaceDir);
    assert.equal(user.status, "ok");
    assert.deepEqual(parseSupportReceptionBlock(user.text).preferences, expected, id);
  }
  fs.writeFileSync(file("USER.md"), Buffer.from([0xff]));
  assert.deepEqual(readWorkspaceUser(workspaceDir), { status: "read_error" });
  fs.unlinkSync(file("USER.md"));
  fs.writeFileSync(other.file("USER.md"), "OUTSIDE_USER");
  fs.linkSync(other.file("USER.md"), file("USER.md"));
  assert.deepEqual(readWorkspaceUser(workspaceDir), { status: "outside_link" });
  fs.unlinkSync(file("USER.md"));
  fs.symlinkSync(other.workspaceDir, file("USER.md"), "junction");
  assert.deepEqual(readWorkspaceUser(workspaceDir), { status: "outside_link" });
});

const combinations = SUPPORT_MODE_ORDER.reduce((rows, field) =>
  rows.flatMap((row) => SUPPORT_MODE_VALUES[field].map((value) => ({ ...row, [field]: value }))), [{}]);

test("J01 all 243 combinations are deterministic and change just one rule per changed answer", () => {
  assert.equal(combinations.length, 243);
  assert.deepEqual(buildInteractionGuidance({}), []);
  const observed = new Set();
  for (const mode of combinations) {
    const rules = buildInteractionGuidance(mode);
    assert.equal(rules.length, 5);
    assert.deepEqual(rules, buildInteractionGuidance(Object.fromEntries(Object.entries(mode).reverse())));
    observed.add(JSON.stringify(rules));
    for (const [index, field] of SUPPORT_MODE_ORDER.entries()) {
      assert.deepEqual(buildInteractionGuidance({ [field]: mode[field] }), [rules[index]]);
      for (const alternative of SUPPORT_MODE_VALUES[field]) {
        if (alternative === mode[field]) continue;
        const changed = buildInteractionGuidance({ ...mode, [field]: alternative });
        assert.deepEqual(changed.flatMap((line, i) => line === rules[i] ? [] : [i]), [index]);
      }
    }
  }
  assert.equal(observed.size, 243);
  const direct = buildInteractionGuidance({
    expressiveness: "high", pacing: "fast", closeness_preference: "reserved",
    emotional_intensity_tolerance: "low", first_need_when_distressed: "emotion_first",
  });
  assert.match(direct[0], /directly.*quiet tone/);
  assert.match(direct[1], /After the opening response.*immediately actionable.*without replying/);
  assert.match(direct[2], /without questions, invitations/);
  assert.match(direct[3], /calm and plain/);
  assert.match(direct[4], /first acknowledge/);
  const slow = buildInteractionGuidance({ pacing: "slow", first_need_when_distressed: "clarity_first" });
  assert.match(slow[0], /without assigning a task.*Wait for.*readiness/);
  assert.match(slow[1], /open by separating the known facts.*entire first sentence must be factual.*later sentences/);
});

test("J01/J06 all 243 drafted USER blocks deliver exactly their five actions in default private chat", async (t) => {
  const { boot, file, ctx } = fixture(t);
  const app = boot();
  const interview = await completeInterview(app.tools);
  assert.equal((await app.submit()).ok, true);
  assert.equal(app.hooks.has("before_model_request"), false);
  const owner = { ...ctx, sessionKey: "agent:main:main", trigger: "user",
    memoryAudience: { kind: "owner-private", agentId: "main" }, assertMemoryAudienceCurrent() {} };
  for (const support of combinations) {
    const { user, interaction_guidance } = draftingBrief({ ...interview, support_reception_mode: support }, root);
    fs.writeFileSync(file("USER.md"), user);
    const { prependContext, prependSystemContext } = await app.hooks.get("before_prompt_build")(
      { currentUserMessage: "我有点低落" }, { ...owner, runId: crypto.randomUUID() });
    assert.doesNotMatch(prependSystemContext, /PERSONA_INTERACTION_V1/);
    const actions = prependContext.split("\n").filter(line => line.startsWith("- ")).map(line => line.slice(2));
    assert.deepEqual(actions, interaction_guidance);
    assert.equal(actions.length, 5);
  }
});

for (const mode of ["init", "rebuild"]) {
  test(`J01/J04 ${mode} legacy five-field import, fixed persona drafting, projection and five-file validation for 243 preferences`, async (t) => {
    const { boot, file, ctx } = fixture(t);
    const app = boot();
    const previous = buildValidDraftFiles();
    const isRebuild = mode === "rebuild";
    const options = isRebuild ? { mode, human: "ENTP", name: "Clara", age: 30 } : { mode };
    const previousSnapshot = isRebuild ? {
      profile_text: previous["persona/PERSONA_PROFILE.md"],
      soul_text: previous["SOUL.md"], memory_text: previous["MEMORY.md"],
    } : undefined;
    if (isRebuild) fs.writeFileSync(file("SOUL.md"), previous["SOUL.md"]);
    let sample, baseline, files;
    for (const support of combinations) {
      const chosen = await completeInterview(app.tools, options);
      const state = { ...chosen, support_reception_mode: support };
      assert.deepEqual(state.support_reception_mode, support);
      await app.interviewManager.clearSession(ctx.sessionKey);
      // Hold the sampled character fixed to isolate the effects of the five answers.
      sample ??= state.sample;
      const interview = { ...state, sample };
      const { interaction_guidance, support_reception_mode, user, ...character } = draftingBrief(interview, root);
      baseline ??= character;
      assert.deepEqual(character, baseline);
      assert.deepEqual(interaction_guidance, buildInteractionGuidance(support));
      // The public example alone decodes the canonical block in the generated brief.
      assert.deepEqual(fromBlock(user.slice(user.indexOf("- Support reception mode:"))), { version: 1, ...support });
      files ??= withSample(isRebuild ? buildRebuildDraftFiles(previous) : previous, interview);
      const result = await runPersonaQualityGate({
        files: { ...files, "USER.md": user,
          "persona/PERSONA_PROFILE.md": files["persona/PERSONA_PROFILE.md"].replace(/^- closeness_preference:.*$/m, "") },
        interview, isRebuild, previousSnapshot,
      });
      assert.equal(result.ok, true, result.errors.join("\n"));
      assert.equal(result.contract.soul.closeness_preference, support.closeness_preference);
      assert.equal(result.llm_reviewed, false);
    }
    assert.equal(fs.existsSync(file("USER.md")), false);
  });
}
