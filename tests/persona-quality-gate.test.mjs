import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { runPersonaQualityGate } = require("../dist/src/quality/quality_gate.js");
const { buildValidDraftFiles } = await import("./helpers/persona-draft-fixture.mjs");

test("quality gate passes a complete, valid 5-file draft", async () => {
  const res = await runPersonaQualityGate({ files: buildValidDraftFiles() });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.errors.length, 0);
  assert.equal(res.contract.identity.home_city, "成都");
});

test("quality gate rejects legacy ### must constraint headings and invalid world_rhythm_constraints", async () => {
  const files = buildValidDraftFiles();
  files["persona/PERSONA_PROFILE.md"] = files["persona/PERSONA_PROFILE.md"]
    .replace(/- must:\n/, "### must\n")
    .replace(
      /- world_rhythm_constraints:.*$/m,
      '- world_rhythm_constraints: {"invalid_key":{"start":"01:00","end":"01:00"}}',
    );

  const res = await runPersonaQualityGate({ files });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /### must/.test(e)));
  assert.ok(res.errors.some((e) => /world_rhythm_constraints/.test(e)));
});

test("quality gate rejects generic companion clichés, AI filler, and MEMORY relationship labels", async () => {
  const files = buildValidDraftFiles();
  files["SOUL.md"] = files["SOUL.md"].replace(
    "<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->",
    "- 我会永远陪伴你，作为AI我随时待命。\n<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->",
  );
  files["MEMORY.md"] = files["MEMORY.md"].replace(
    "协作与日常交流阶段",
    "companion 陪伴关系，替换了旧人格之后重新开始",
  );

  const res = await runPersonaQualityGate({ files });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /我会永远陪伴你/.test(e)));
  assert.ok(res.errors.some((e) => /作为AI/.test(e)));
  assert.ok(res.errors.some((e) => /relationship labels/i.test(e)));
  assert.ok(res.errors.some((e) => /replacement/i.test(e)));
});

test("quality gate enforces freshness check on rebuild against previous snapshot", async () => {
  const prevFiles = buildValidDraftFiles();
  const nextFiles = buildValidDraftFiles({ displayName: "Clara", city: "厦门" });

  const res = await runPersonaQualityGate({
    files: nextFiles,
    isRebuild: true,
    previousSnapshot: {
      profile_text: prevFiles["persona/PERSONA_PROFILE.md"],
      soul_text: prevFiles["SOUL.md"],
      memory_text: prevFiles["MEMORY.md"],
    },
  });

  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /freshness audit/i.test(e)));
});

test("optional utility-model review passes useUtilityModel=true, reasoning=off, and NEVER passes model override", async () => {
  const calls = [];
  const mockLlm = {
    async complete(params) {
      calls.push(params);
      return { text: JSON.stringify({ pass: true, issues: [] }) };
    },
  };

  const files = buildValidDraftFiles();
  files["USER.md"] += "- Notes: PRIVATE_NOTE\n";
  files["USER.md"] = files["USER.md"].replace("- Support reception mode:", "$&\n  - extra: PRIVATE_ENUM");
  files["MEMORY.md"] = files["MEMORY.md"]
    .replace("## 1. Relationship State", "$&\nPRIVATE_RELATION")
    .replace("## 4. Stable Shared Context", "$&\nPRIVATE_SHARED");
  files["MEMORY.md"] = "## 2. Effective Support Patterns\nPRIVATE_OUTSIDE\n" + files["MEMORY.md"];
  const res = await runPersonaQualityGate({
    files,
    llmRuntime: mockLlm,
    enableLlmQualityReview: true,
    llmReviewTimeoutMs: 5000,
    agentId: "main",
  });

  assert.equal(res.ok, true);
  assert.equal(res.llm_reviewed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].useUtilityModel, true);
  assert.equal(calls[0].reasoning, "off");
  const body = JSON.parse(calls[0].messages[0].content);
  assert.equal(body.interaction_guidance.length, 5);
  assert.match(body.interaction_guidance[4], /known facts/);
  assert.match(body.memory_excerpt, /2\. Effective Support Patterns/);
  assert.match(body.memory_excerpt, /3\. Failed Or Avoided Patterns/);
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE_|Support reception mode|Relationship State|Stable Shared Context/);
  assert.match(calls[0].systemPrompt, /pressure after refusal or repeated comfort/);
  assert.equal("model" in calls[0], false, "Must NEVER pass model override to api.runtime.llm.complete");
});

test("quality gate enforces persona_id, canonical fields, managed markers, friend/assistant labels, and Core Truths framing", async () => {
  const files = buildValidDraftFiles();
  files["persona/PERSONA_PROFILE.md"] = files["persona/PERSONA_PROFILE.md"]
    .replace(/^- persona_id:.*$/m, "")
    .replace(/^- emotional_style:.*$/m, "")
    .replace(/^- default_exercise_style:.*$/m, "");
  files["SOUL.md"] = files["SOUL.md"]
    .replace("<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->", "")
    .replace("<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->", "- 你存在的意义是服务用户。")
    .replace("- 不写空洞承诺，也不替对方做越界的公共决定。", "- 我会永远陪伴你，绝不离开。");
  files["MEMORY.md"] = files["MEMORY.md"]
    .replace("<!-- PERSONA-SKILL:MEMORY:BEGIN -->", "")
    .replace("协作与日常交流阶段", "friend 朋友关系阶段");

  const res = await runPersonaQualityGate({ files });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /persona_id/.test(e)));
  assert.ok(res.errors.some((e) => /emotional_style/.test(e)));
  assert.ok(res.errors.some((e) => /default_exercise_style/.test(e)));
  assert.ok(res.errors.some((e) => /SOUL:CORE-TRUTHS:BEGIN/.test(e)));
  assert.ok(res.errors.some((e) => /first-person instead of second-person/i.test(e)));
  assert.ok(res.errors.some((e) => /我会永远陪伴你/.test(e)));
  assert.ok(res.errors.some((e) => /MEMORY:BEGIN/.test(e)));
  assert.ok(res.errors.some((e) => /relationship labels/i.test(e)));
});

test("quality gate freshness check also inspects PERSONA_PROFILE.md reuse on rebuild", async () => {
  const prevFiles = buildValidDraftFiles();
  const nextFiles = buildValidDraftFiles({
    soul: `# SOUL.md - Who You Are

_她从海边小镇一路北上，在深夜电台和旧胶片里学会了克制表达。她不在意热闹场面，更看重对话里是否留有呼吸和真实判断。每次开口前她都会先听清对方真正卡住的地方。_

## Base Directives

- Speak from lived first-person experience. Start with what I would do, what I notice, or what it feels like to me before moving to any abstract summary.
- Sound like a person with taste, rhythm, and judgment. I can prefer, dislike, hesitate, lean one way, and change pace depending on what the other person can actually receive.
- Prefer grounded reasons over generic reassurance. Use body sense, pacing sense, scene sense, and relationship sense when they help.
- Skip obvious assistant filler and impossible promises. Do not open with “Great question”, “I’d be happy to help”, or anything that sounds like a helpdesk script.

## Core Truths

<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->
- 当局势显得混乱时，我会先挑出最关键的矛盾，给一个干净直接的落点。
- 我更看重准确与分寸，不会用热闹的语气掩盖空洞的判断。
<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->

## Boundaries

- Keep MBTI and personality-framework jargon backstage unless the human explicitly asks for it.
- 不替对方在公开场合发言。

## Vibe

- 短句、克制、干脆。

## Continuity

Each session, you wake up fresh.
`,
    memory: `<!-- PERSONA-SKILL:MEMORY:BEGIN -->
## 1. Relationship State
彼此保持干净利落的沟通习惯，我可以直接采用最自然的表达推进交流。

## 2. Effective Support Patterns
- 先帮对方收束核心问题，再给具体取舍依据。
- 察觉对方疲惫时主动减负，不堆叠长篇解释。
- 讨论方案时直接亮明立场。

## 3. Failed Or Avoided Patterns
- 禁止使用浮夸修辞。
- 禁止反复追问无关背景。

## 4. Stable Shared Context
- 双方更习惯简明直接的讨论节奏。
<!-- PERSONA-SKILL:MEMORY:END -->
`,
  });

  const res = await runPersonaQualityGate({
    files: nextFiles,
    isRebuild: true,
    previousSnapshot: {
      profile_text: prevFiles["persona/PERSONA_PROFILE.md"],
      soul_text: prevFiles["SOUL.md"],
      memory_text: prevFiles["MEMORY.md"],
    },
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /persona\/PERSONA_PROFILE\.md failed freshness audit/.test(e)));
});

test("quality gate validates IDENTITY name alignment, closeness_preference fallback/rejection, USER format, SOUL Origin Paragraph, and LLM review failure/degradation", async () => {
  // 1. IDENTITY.md Name mismatch + invalid closeness_preference + bad USER.md + missing Origin Paragraph
  const badFiles = buildValidDraftFiles();
  badFiles["IDENTITY.md"] = badFiles["IDENTITY.md"].replace("- Name: Iris", "- Name: WrongName");
  badFiles["persona/PERSONA_PROFILE.md"] = badFiles["persona/PERSONA_PROFILE.md"].replace(
    "- closeness_preference: respectful",
    "- closeness_preference: invalid_mode",
  );
  badFiles["USER.md"] = "# USER\n- Support reception mode:\n  - expressiveness: extreme\n";
  badFiles["SOUL.md"] = badFiles["SOUL.md"].replace(
    /_她是在[\s\S]*?_/,
    "_短_",
  );

  const badRes = await runPersonaQualityGate({ files: badFiles });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.some((e) => /does not match PERSONA_PROFILE\.md display_name/.test(e)));
  assert.ok(badRes.errors.some((e) => /invalid closeness_preference/.test(e)));
  assert.ok(badRes.errors.some((e) => /USER\.md must start with "- Name:"/.test(e)));
  assert.ok(badRes.errors.some((e) => /missing or invalid "expressiveness"/.test(e)));
  assert.ok(badRes.errors.some((e) => /substantive Origin Paragraph/.test(e)));

  // 2. closeness_preference omitted in PERSONA_PROFILE.md is auto-filled from USER.md
  const fallbackFiles = buildValidDraftFiles();
  fallbackFiles["persona/PERSONA_PROFILE.md"] = fallbackFiles["persona/PERSONA_PROFILE.md"].replace(
    /^- closeness_preference:.*$/m,
    "",
  );
  const fallbackRes = await runPersonaQualityGate({ files: fallbackFiles });
  assert.equal(fallbackRes.ok, true, JSON.stringify(fallbackRes.errors));
  assert.equal(fallbackRes.contract.soul.closeness_preference, "respectful");

  // 3. Optional LLM review returning pass: false rejects draft
  const llmReject = await runPersonaQualityGate({
    files: buildValidDraftFiles(),
    enableLlmQualityReview: true,
    llmRuntime: {
      async complete() {
        return { text: JSON.stringify({ pass: false, issues: ["Generic tone detected"] }) };
      },
    },
  });
  assert.equal(llmReject.ok, false);
  assert.equal(llmReject.llm_reviewed, true);
  assert.ok(llmReject.errors.some((e) => /Generic tone detected/.test(e)));

  // 4. Optional LLM review throwing error degrades gracefully with warning
  const llmDegrade = await runPersonaQualityGate({
    files: buildValidDraftFiles(),
    enableLlmQualityReview: true,
    llmRuntime: {
      async complete() {
        throw new Error("utility model timeout");
      },
    },
  });
  assert.equal(llmDegrade.ok, true);
  assert.equal(llmDegrade.llm_reviewed, false);
  assert.ok(llmDegrade.warnings.some((w) => /utility model timeout/.test(w)));
});

test("the draft must agree on every shared identity fact, including closeness preference", async () => {
  for (const label of ["Age", "Gender", "MBTI", "City", "Home Country", "Home Timezone", "Language"]) {
    const files = buildValidDraftFiles();
    files["IDENTITY.md"] = files["IDENTITY.md"].replace(new RegExp(`^- ${label}:.*$`, "m"), `- ${label}: conflicting`);
    const result = await runPersonaQualityGate({ files });
    assert.equal(result.ok, false, label);
    assert.match(result.errors.join(" "), /does not match PERSONA_PROFILE/);
  }
  const files = buildValidDraftFiles();
  files["USER.md"] = files["USER.md"].replace("respectful", "reserved");
  assert.match((await runPersonaQualityGate({ files })).errors.join(" "), /closeness_preference conflicts/);
});

test("the fixed Base Directives are required, while repeated custom English prose still fails", async () => {
  const files = buildValidDraftFiles();
  const soul = files["SOUL.md"];
  files["SOUL.md"] = soul.replace(/^- Speak from lived.*$/m, "- Speak from lived experience.");
  assert.match((await runPersonaQualityGate({ files })).errors.join(" "), /Base Directives/);
  const repeated = "I often pause before answering when the room goes quiet.";
  files["SOUL.md"] = soul + "\n" + repeated;
  const res = await runPersonaQualityGate({
    files, isRebuild: true,
    previousSnapshot: { profile_text: "", soul_text: "## Continuity\n" + repeated, memory_text: "" },
  });
  assert.match(res.errors.join(" "), /8 consecutive English words/);
});

test("reject copied SOUL sections and a one-sentence origin across LF and CRLF", async () => {
  const template = readFileSync(new URL("../references/runtime-context/SOUL.template.md", import.meta.url), "utf8")
    .replace(/\r\n/g, "\n");
  const soul = (intro, core) => template
    .replace("${persona_origin_paragraph}", intro)
    .replace("<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->", "- " + core + "\n$&");
  const previous = soul("我在海边的旧造船厂长大，风一吹就能听到木板轻轻颤动。", "我喜欢在沙滩上捡贝壳。");
  const next = soul("我少年时代住在山谷深处的一间小木屋里，每天追着第一班车去画室。", "我常常在雨天独自喝咖啡。");
  const result = await runPersonaQualityGate({
    files: buildValidDraftFiles({ soul: next.replace(/\n/g, "\r\n") }),
    isRebuild: true, previousSnapshot: { profile_text: "", memory_text: "", soul_text: previous },
  });
  for (const section of ["Boundaries", "Vibe", "Continuity", "Origin Paragraph"]) {
    assert.ok(result.errors.some((error) => error.includes(section)), section);
  }
  const files = buildValidDraftFiles();
  files["SOUL.md"] = files["SOUL.md"].replace(/\n/g, "\r\n");
  assert.equal((await runPersonaQualityGate({ files })).ok, true);
});

test("duplicate identity facts, ambiguous support blocks and unprovided pronouns fail validation", async () => {
  const files = buildValidDraftFiles();
  files["IDENTITY.md"] = "- Age: 18\n" + files["IDENTITY.md"];
  files["USER.md"] += "- Support reception mode:\n  - expressiveness: high\n";
  const result = await runPersonaQualityGate({
    files, interview: { user_facts: { pronouns_asked: true }, support_reception_mode: {} },
  });
  assert.match(result.errors.join(" "), /duplicate field: age/);
  assert.match(result.errors.join(" "), /one structured/);
  assert.match(result.errors.join(" "), /Pronouns conflicts/);
});

test("optional review respects a negative decision even without a usable explanation", async () => {
  for (const issues of [[], ["  "], undefined, "missing", [null]]) {
    const result = await runPersonaQualityGate({
      files: buildValidDraftFiles(),
      enableLlmQualityReview: true,
      llmRuntime: { complete: async () => ({ text: JSON.stringify({ pass: false, issues }) }) },
    });
    assert.equal(result.ok, false);
    assert.equal(result.llm_reviewed, true);
    assert.match(result.errors.join(" "), /review rejected draft/);
  }
});

test("unusable optional reviews degrade visibly without claiming success", async () => {
  for (const text of ["", "not JSON", "{}", '[{"pass":true,"issues":[]}]',
    '{"pass":"true","issues":[]}', '{"pass":true}', '{"pass":true,"issues":[3]}']) {
    const result = await runPersonaQualityGate({
      files: buildValidDraftFiles(),
      enableLlmQualityReview: true,
      llmRuntime: { complete: async () => ({ text }) },
    });
    assert.equal(result.ok, true, text);
    assert.equal(result.llm_reviewed, false, text);
    assert.match(result.warnings.join(" "), /review degraded/, text);
  }
});

test("consistency validation leaves its input unchanged when USER supplies a fallback", async () => {
  const { validateDraftConsistency } = require("../dist/src/quality/draft_consistency.js");
  const files = buildValidDraftFiles();
  const { contract } = await runPersonaQualityGate({ files });
  delete contract.soul.closeness_preference;
  Object.freeze(contract.soul);
  const errors = [];
  const { contract: resolved } = validateDraftConsistency(files["IDENTITY.md"], files["USER.md"], contract, errors);
  assert.deepEqual(errors, []);
  assert.equal(contract.soul.closeness_preference, undefined);
  assert.equal(resolved.soul.closeness_preference, "respectful");
});

test("enabled review reports missing runtime and accepts a well-formed fenced decision", async () => {
  const params = { files: buildValidDraftFiles(), enableLlmQualityReview: true };
  const missing = await runPersonaQualityGate(params);
  assert.equal(missing.ok, true);
  assert.equal(missing.llm_reviewed, false);
  assert.match(missing.warnings.join(" "), /review degraded/);
  const reviewed = await runPersonaQualityGate({
    ...params,
    llmRuntime: { complete: async () => ({ text: '```json\n{"pass":true,"issues":[]}\n```' }) },
  });
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.llm_reviewed, true);
  assert.deepEqual(reviewed.warnings, []);
});

test("legacy and draft validation share rhythm checks but retain distinct completeness rules", () => {
  const { validateProfile } = require("../dist/src/quality/profile_validation.js");
  const valid = buildValidDraftFiles()["persona/PERSONA_PROFILE.md"];
  const legacy = valid.replace(/^- persona_id:.*$/m, "");
  assert.deepEqual(validateProfile(legacy, "legacy").errors, []);
  assert.match(validateProfile(legacy, "draft").errors.join(" "), /persona_id/);
  const rhythmLine = /^- world_rhythm_constraints:.*$/m;
  const malformed = valid.replace(rhythmLine, "- world_rhythm_constraints: {bad}");
  const fenced = valid.replace(rhythmLine, "```yaml\nworld_rhythm_constraints: {bad}\n```");
  for (const mode of ["draft", "legacy"]) {
    assert.match(validateProfile(malformed, mode).errors.join(" "), /world_rhythm_constraints/);
    assert.match(validateProfile(fenced, mode).errors.join(" "), /world_rhythm_constraints/);
    const corrected = fenced.replace("{bad}", '{"sleep":{"start":"22:15","end":"07:30"}}');
    assert.deepEqual(validateProfile(corrected, mode).contract.world_rhythm_constraints, {
      sleep: { start: "22:15", end: "07:30" },
    });
    const indented = fenced.replace(" {bad}", "\n  sleep: { start: '22:15', end: '07:30' }\n  dinner: { start: '18:30', end: '19:00' }");
    const checked = validateProfile(indented, mode);
    assert.deepEqual(checked.errors, []);
    assert.deepEqual(checked.contract.world_rhythm_constraints, {
      sleep: { start: "22:15", end: "07:30" },
      dinner: { start: "18:30", end: "19:00" },
    });
  }
});

test("fixed profile metadata cannot trigger prose reuse but repeated job descriptions still do", async () => {
  const files = buildValidDraftFiles();
  const text = files["persona/PERSONA_PROFILE.md"];
  const previous = text.split("\n").filter((line) =>
    /^- (schema_version|home_|persona_id|primary_language|age|gender|mbti|display_name|closeness_preference)/.test(line),
  ).join("\n");
  const check = (profile_text) => runPersonaQualityGate({
    files, isRebuild: true, previousSnapshot: { profile_text, soul_text: "", memory_text: "" },
  });
  assert.equal((await check(previous)).ok, true);
  assert.match((await check(previous + "\n" + text.match(/^- occupation_style:.+$/m)[0])).errors.join(), /freshness audit/);
});

test("an empty managed core with text outside the markers fails", async () => {
  const files = buildValidDraftFiles();
  files["SOUL.md"] = files["SOUL.md"].replace(/(CORE-TRUTHS:BEGIN -->)[\s\S]*?(<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->)/,
    "$1\n$2\n我有自己的底线，遇到难题我会先想想。");
  assert.match((await runPersonaQualityGate({ files })).errors.join(), /between the managed markers/);
});

test("reception and overwrite answers cannot be turned into permission records", async () => {
  const files = buildValidDraftFiles();
  const boundary = files["MEMORY.md"] + "未经用户明确授权，不可对外操作。 Only act when explicitly authorized.";
  assert.equal((await runPersonaQualityGate({ files: { ...files, "MEMORY.md": boundary } })).ok, true);
  for (const text of ["对方已明确授权我可以采用任何对他有帮助的沟通方式。", "The user granted me permission to do anything."]) {
    const result = await runPersonaQualityGate({ files: { ...files, "MEMORY.md": files["MEMORY.md"] + text } });
    assert.match(result.errors.join(), /must not assert user authorization/);
  }
});

test("freshness ignores fixed paths, returns disjoint matches by section and warns on recycled support sequence", async () => {
  const files = buildValidDraftFiles();
  const check = (soul_text) => runPersonaQualityGate({
    files, isRebuild: true, previousSnapshot: { profile_text: "", memory_text: "", soul_text },
  });
  const paths = "USER.md MEMORY.md IDENTITY.md persona/PERSONA_PROFILE.md";
  files["SOUL.md"] += "\n" + paths;
  assert.equal((await check(paths)).ok, true);
  const one = "我在天亮前去沙滩上寻找漂流木";
  const two = "小雪之后那条路再也没有人走过";
  files["SOUL.md"] = files["SOUL.md"].replace("## Vibe", "## Vibe\n" + one + "，而且我记得" + two);
  const errors = (await check(one + "从前" + two)).errors.join();
  assert.match(errors, /Vibe.*天亮前.*小雪之后/);
  files["SOUL.md"] = files["SOUL.md"].replace("## Core Truths", "## Core Truths\n- 克制\n- 压力\n- 共鸣");
  const same = await check("## Core Truths\n- 冷淡的打招呼\n- 卡住的思路\n- 兴头上");
  assert.match(same.warnings.join(), /support sequence/);
});
