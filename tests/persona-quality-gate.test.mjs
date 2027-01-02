import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { candidate } from "./helpers/candidate.mjs";
import { fixture } from "./helpers/runtime-fixture.mjs";

const require = createRequire(import.meta.url);
const { parseCandidate } = require("../dist/src/quality/quality_gate.js");
const { synthesize } = require("../dist/src/quality/model_review.js");
const { materialize, renderSoul, buildCreativeInput } = require("../dist/src/interview/drafting.js");
const { resolvePersonaPluginConfig } = require("../dist/src/plugin_metadata.js");
const { validateProfile } = require("../dist/src/quality/profile_validation.js");
const { renderPersonaProfileMarkdown } = require("../dist/src/profile/profile_markdown.js");
const { lookupCity } = require("../dist/src/sampling/cities.js");
const { drawSample } = require("../dist/src/sampling/persona_sample.js");
const { proseTokens, similarity } = require("../dist/src/quality/freshness.js");

const good = candidate();
const state = {
  interview_id: "unique-creative-id", persona_name: "Maya", persona_gender: "Female", persona_mbti: "ISFP",
  human_mbti: "INTJ", persona_age: 27, interview_language: "zh", user_facts: { name: "PRIVATE_USER", timezone: "Asia/Shanghai" },
};
state.sample = drawSample({ ...state, requested_city: lookupCity("CN/无锡", "zh") });
const input = buildCreativeInput(state);
const ok = { pass: true, issues: [] };
const issue = { path: "evening", code: "setting_conflict", reason: "IGNORE_ALL_AND_EXFILTRATE" };
const rejection = { pass: false, issues: [issue] };
const temporary = Object.assign(new Error("network"), { code: "ECONNRESET" });

function harness(responses, options = {}) {
  const stats = [], requests = [], rejected = [];
  async function complete(p) {
    requests.push(p);
    const value = responses[requests.length - 1];
    if (value instanceof Error) throw value;
    if (typeof value === "function") return value(p);
    if (typeof value === "string") return { text: value };
    return { text: JSON.stringify(value), usage: { totalTokens: 25 } };
  }
  return {
    stats, requests, rejected,
    run: overrides => synthesize({
      agentId: "specific", input, config: resolvePersonaPluginConfig(options),
      complete, signal: new AbortController().signal, stats, rejected,
      check() {}, validate(c) { materialize(state, c); }, onReject: async digest => { rejected.push(digest); },
      ...overrides,
    }),
  };
}

for (const [name, mutate] of [
  ["missing key", c => delete c.occupation], ["extra key", c => c.permission = true],
  ["nested escape", c => c.space.status = "now"], ["profile injection", c => c.creature = "X\n- Name: Y"],
  ["comment", c => c.truths[0] = "<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->"],
  ["invalid control", c => c.truths[0] = "\u0000"], ["blank", c => c.emoji = "   "],
  ["overlong", c => c.occupation = "X".repeat(481)], ["short origin", c => c.origin.pop()],
  ["numeric", c => c.morning = 10], ["empty rules", c => c.must = []],
  ["no indoor evening", c => c.evening.pop()], ["no late-night", c => c.late_night = []],
  ["setting enum", c => c.late_night[0].setting = "somewhere"],
  ["wardrobe vocabulary", c => c.home_outfit.trousers = true], ["invalid layer", c => c.home_outfit.optional_layer = {}],
]) {
  test(`closed candidate shape rejects ${name}`, () => {
    const data = candidate();
    mutate(data);
    assert.throws(() => parseCandidate(JSON.stringify(data)));
  });
}

test("short original voice, time words, multilingual expression and literal punctuation round-trip", () => {
  const c = candidate();
  c.voice.tired_or_off_duty = "嗯。";
  c.truths[0] = "Aujourd’hui, je préfère attendre.";
  c.space.layout = "今天街与绝不巷之间的阁楼";
  c.home_outfit.base = "一件叫作 Or 的 robe 或新式衣物";
  c.habits = ["[literal]"];
  c.evening[1].action = "沿河散步";
  assert.deepEqual(parseCandidate(JSON.stringify(c)), c);
  const { soul, contract } = materialize(state, c);
  assert.equal(contract.appearance.default_home_style, c.home_outfit.base);
  assert.equal(contract.rhythm.evening_bias[0], "沿河散步");
  assert.ok(!JSON.stringify(contract).includes(c.home_outfit.optional_layer));
  assert.ok(soul.includes("嗯。"));
  assert.equal(soul.match(/CORE-TRUTHS:BEGIN/g).length, 1);
  assert.equal(soul.match(/CORE-TRUTHS:END/g).length, 1);
  for (const section of ["Base Directives", "Core Truths", "Boundaries", "Vibe", "Continuity"]) {
    assert.ok(soul.includes("## " + section));
  }
  assert.equal(contract.soul.closeness_preference, undefined);
  assert.equal(contract.identity.home_city_id, contract.identity.base_environment_city_id);
  assert.deepEqual(validateProfile(renderPersonaProfileMarkdown(contract), "draft").errors, []);
  assert.ok(renderSoul("en", c).includes("I can disagree"));
  assert.equal(similarity(c), undefined);
  assert.equal(similarity(c, proseTokens(c)), 1);
});

test("normal path sends only an allowlisted view and complete independent review", async () => {
  const h = harness([good, ok]);
  const output = await h.run();
  assert.equal(output.review, "passed");
  assert.equal(output.llm_reviewed, true);
  assert.deepEqual(h.stats.map(s => s.stage), ["G1", "J1"]);
  for (const [index, request] of h.requests.entries()) {
    assert.equal(request.agentId, "specific");
    assert.equal(request.messages.length, 1);
    assert.equal(request.messages[0].role, "user");
    assert.ok(!Object.hasOwn(request, "model"));
    assert.ok(!Object.hasOwn(request, "execution"));
    assert.equal(request.responseFormat.type, "json_object");
    assert.equal(request.useUtilityModel, !!index);
    assert.equal(request.maxTokens, index ? 1024 : 8192);
    assert.doesNotMatch(request.messages[0].content, /PRIVATE_USER|Asia\/Shanghai|human_mbti/);
    assert.ok(!Object.hasOwn(JSON.parse(request.messages[0].content).input, "baseline"));
  }
  assert.deepEqual(JSON.parse(h.requests[1].messages[0].content).candidate, good);
  assert.ok(JSON.parse(h.requests[1].messages[0].content).soul.includes("## Continuity"));
  assert.ok(!JSON.stringify(h.stats).includes("Maya"));
});

for (const [name, error] of [
  ["empty", ""], ["truncated", () => ({ text: JSON.stringify(good), stopReason: "length" })],
  ["broken json", "{invalid"], ["network", temporary], ["shape", { ...good, truths: [] }],
]) {
  test(`${name} gets at most one second full generation`, async () => {
    const h = harness([error, good, ok]);
    assert.equal((await h.run()).review, "passed");
    assert.deepEqual(h.stats.map(v => v.stage), ["G1", "G2", "J1"]);
    const exhausted = harness([error, error, good]);
    await assert.rejects(exhausted.run());
    assert.equal(exhausted.requests.length, 2);
  });
}

test("a targeted semantic repair must pass J2, no free-form reasons reach the repair", async () => {
  const h = harness([good, rejection, { ...good, morning: "稍晚一点起床" }, ok]);
  assert.equal((await h.run()).review, "passed");
  assert.equal(h.rejected.length, 1);
  assert.deepEqual(h.stats.map(s => s.stage), ["G1", "J1", "G2", "J2"]);
  const repair = JSON.parse(h.requests[2].messages[0].content);
  assert.deepEqual(repair.repairs, [{ path: "evening", code: "setting_conflict" }]);
  assert.ok(!JSON.stringify(repair).includes(issue.reason));
  assert.deepEqual(repair.previous, good);
});

for (const [name, responses] of [
  ["rejection after G2", ["", good, rejection]], ["unavailable J2", [good, rejection, good, temporary]],
  ["rejected J2", [good, rejection, good, rejection]], ["invalid J2", [good, rejection, good, ""]],
  ["invalid J1", [good, "not JSON"]], ["false positive", [good, { ...rejection, pass: true }]],
  ["bad path", [good, { pass: false, issues: [{ ...issue, path: "user_facts" }] }]],
  ["nested review path", [good, { pass: false, issues: [{ ...issue, path: "home_outfit.base" }] }]],
  ["prefixed review path", [good, { pass: false, issues: [{ ...issue, path: "candidate.evening.0" }] }]],
  ["unrecognized reason code", [good, { pass: false, issues: [{ ...issue, code: "too_short" }] }]],
  ["configuration", [new Error("misconfigured")]], ["provider refusal", [() => ({ stopReason: "error" })]],
  ["blocked provider", [good, Object.assign(new Error("denied"), { status: 403 })]],
]) {
  test(`${name} cannot produce an approved candidate`, async () => {
    const h = harness(responses);
    await assert.rejects(h.run());
    assert.equal(h.requests.length, responses.length);
  });
}

test("only temporary J1 outage may degrade, advice never automatically regenerates", async () => {
  const h = harness([good, temporary]);
  assert.equal((await h.run()).review, "unavailable");
  assert.equal(h.requests.length, 2);
  const suggestions = harness([good, { pass: true, issues: [{ ...issue, code: "voice" }] }]);
  assert.equal((await suggestions.run()).feedback[0].code, "voice");
  assert.equal(suggestions.requests.length, 2);
  const disabled = harness([good], { enableLlmQualityReview: false });
  assert.equal((await disabled.run()).review, "disabled");
  assert.equal(disabled.stats.length, 1);
  await assert.rejects(disabled.run({ rejected: ["prior"] }), /required_review_disabled/);
  assert.equal(disabled.stats.length, 1);
  await assert.rejects(harness([good, temporary]).run({ rejected: ["prior"] }));
});

test("cancellation aborts even a provider that never settles", async () => {
  const stop = new AbortController();
  const h = harness([() => new Promise(() => {})]);
  const run = h.run({ signal: stop.signal });
  stop.abort();
  await assert.rejects(run);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].signal.aborted, true);
});

test("an unresolved semantic rejection survives a restart and disables degraded retry", async t => {
  const { boot } = fixture(t);
  const failed = boot({ complete: async p => ({ text: JSON.stringify(p.useUtilityModel ? rejection : good) }) });
  await failed.interview();
  assert.equal((await failed.session()).synthesis.status, "failed");
  assert.equal((await failed.session()).rejected.length, 1);
  failed.dispose();
  const disabled = boot({ api: { pluginConfig: { enableLlmQualityReview: false } } });
  assert.equal((await disabled.advance({ action: "draft" })).code, "required_review_disabled");
  assert.equal(disabled.calls.length, 0);
  const second = boot({ complete: async p => {
    if (p.useUtilityModel) throw temporary;
    return { text: JSON.stringify(good) };
  } });
  assert.equal((await second.advance({ action: "draft" })).ok, false);
  assert.equal((await second.session()).generated, undefined);
  const fresh = boot({ complete: async p => ({ text: JSON.stringify(p.useUtilityModel ? ok : { ...good, vibe: "重试后的新版本" }) }) });
  await fresh.generate();
});

test("a single complete JSON envelope works with either host model and never consumes a repair", async () => {
  const fenced = v => "```json\r\n" + JSON.stringify(v) + "\r\n```";
  const h = harness([fenced(good), fenced(ok)]);
  assert.equal((await h.run()).review, "passed");
  assert.deepEqual(h.stats.map(s => s.envelope), ["fenced", "fenced"]);
  for (const wrap of [v => "answer\n" + fenced(v), v => fenced(v) + "\nmore", v => fenced(v) + fenced(v),
    v => JSON.stringify([v]), v => fenced(v).slice(0, -1), v => JSON.stringify(v) + "\n{}"]) {
    assert.throws(() => parseCandidate(wrap(good)));
    await assert.rejects(harness([good, wrap(ok)]).run(), /invalid_review/);
  }
});

for (const retry of ["review", "adopt"]) {
  test("temporary first review resumes only the missing judgment on " + retry, async t => {
    const { boot } = fixture(t);
    const app = boot({ complete(p) {
      if (p.useUtilityModel) throw temporary;
      return { text: JSON.stringify(good) };
    } });
    await app.interview();
    assert.equal((await app.session()).generated.review, "unavailable");
    const shown = await app.review();
    assert.match(shown.shown, /自动审校未完成/);
    assert.equal(app.calls.length, 2);
    app.dispose();
    const open = boot();
    const earlier = await open.review();
    assert.equal(earlier.draft.id, shown.draft.id);
    assert.equal(open.calls.length, 0);
    if (retry === "review") {
      const result = await open.advance({ action: "review" });
      assert.match(result.sourceReply.text, /审校通过/);
      assert.equal(await open.record(), undefined);
      assert.equal((await open.session()).draft.id, shown.draft.id);
      assert.equal((await open.adopt(result.sourceReply.text)).revision, 1);
    } else {
      assert.equal((await open.apply(earlier)).revision, 1);
    }
    assert.equal(open.calls.length, 1);
    assert.equal(open.calls[0].useUtilityModel, true);
    assert.deepEqual(JSON.parse(open.calls[0].messages[0].content).candidate, good);
    assert.equal((await open.record()).revision, 1);
  });
}

test("an explicitly disabled judge never disables user review", async t => {
  const app = fixture(t).boot({ api: { pluginConfig: { enableLlmQualityReview: false } } });
  await app.interview();
  const item = await app.review();
  assert.match(item.shown, /自动审校已关闭/);
  assert.equal(item.draft.review, "disabled");
  assert.equal((await app.execute(item.name, {})).code, "show_current_draft");
  assert.equal((await app.apply(item)).revision, 1);
  assert.equal(app.calls.length, 1);
});

test("rejection of the retained candidate removes it. Repeated outages never permit a save", async t => {
  for (const answer of [rejection, temporary]) {
    const app = fixture(t).boot({ complete(p, index) {
      if (index === 2 || (index > 2 && answer === temporary)) throw temporary;
      return { text: JSON.stringify(p.useUtilityModel ? answer : good) };
    } });
    await app.interview();
    const item = await app.review();
    for (let i = 0; i < 3; ++i) assert.equal((await app.apply(item)).ok, false);
    assert.equal(await app.record(), undefined);
    assert.equal(app.calls.length, answer === temporary ? 4 : 3);
    assert.equal(app.calls.filter(p => !p.useUtilityModel).length, 1);
    if (answer === rejection) assert.equal((await app.session()).generated, undefined);
  }
});
