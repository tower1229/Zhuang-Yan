import os from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("package.json and openclaw.plugin.json satisfy v4.0 OpenClaw >=2026.12.21 contract", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "openclaw.plugin.json"), "utf8"));

  assert.equal(pkg.version, "4.0.5");
  assert.equal(pkg.engines?.node, ">=24.22.1 <25 || >=26.12.1");
  assert.equal(pkg.peerDependencies?.openclaw, ">=2026.12.21");
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.deepEqual(pkg.openclaw?.extensions, ["./dist/index.js"]);
  assert.equal(pkg.openclaw?.compat?.pluginApi, ">=2026.12.21");
  assert.equal(pkg.openclaw?.install?.minHostVersion, ">=2026.12.21");

  assert.equal(manifest.id, "persona-plugin");
  assert.equal(manifest.version, "4.0.5");
  assert.equal(manifest.configSchema?.additionalProperties, false);
  assert.deepEqual(manifest.contracts?.conversationAccess, ["read"]);
  assert.deepEqual(manifest.contracts?.tools, [
    "persona_lifecycle_status",
    "persona_lifecycle_doctor",
    "persona_interview_advance",
    "persona_commit_initialization",
    "persona_rebuild_managed_profile",
    "persona_apply_change",
  ]);
});

test("the pinned development host can use its overridden parsers, glob matcher, WebSocket and npm CLI", () => {
  const host = createRequire(require.resolve("openclaw"));
  const { parseHTML, DOMParser } = host("linkedom");
  const { document } = parseHTML('<main><a class="topic">a &amp; b</a></main>');
  assert.equal(document.querySelector("a.topic").textContent, "a & b");
  const xml = new DOMParser().parseFromString('<doc><field id="ok"/></doc>', "text/xml");
  assert.equal(xml.querySelector("field").getAttribute("id"), "ok");
  const parser = host("parse5");
  const html = "<p>one &amp; two</p>";
  assert.equal(parser.serialize(parser.parseFragment(html)), html);
  assert.equal(host("minimatch").minimatch("src/profile/profile_parser.ts", "src/**/*.ts"), true);
  assert.equal(typeof host("ws").WebSocketServer, "function");
  assert.equal(host("ws/package.json").version, require("../package.json").overrides["openclaw@2026.12.21"].ws);
  const npm = host.resolve("npm/package.json");
  assert.ok(fs.existsSync(path.resolve(path.dirname(npm), host("npm/package.json").bin.npm)));
});

test("dist/index.js exports only personaPluginEntry and default (no legacy bridge symbols)", () => {
  const entryPath = path.join(repoRoot, "dist", "index.js");
  assert.equal(fs.existsSync(entryPath), true, "dist/index.js must exist after build");
  const mod = require(entryPath);
  assert.equal(mod.default?.id, "persona-plugin");
  assert.equal(mod.personaPluginEntry?.id, "persona-plugin");
  assert.equal("getPersonaPluginBridge" in mod, false);
  assert.equal("PERSONA_PLUGIN_BRIDGE_SYMBOL" in mod, false);
});

test("preserved MBTI and protocol core assets exist", () => {
  const indexPath = path.join(repoRoot, "assets", "mbti", "mbti-index.json");
  const mbtiIndex = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  const types = Object.keys(mbtiIndex.reverse_lookup ?? {}).filter((k) => !k.startsWith("_"));
  assert.equal(types.length, 16);

  for (const type of types) {
    const refPath = path.join(repoRoot, "references", "mbti", `${type}.md`);
    assert.equal(fs.existsSync(refPath), true, `Missing references/mbti/${type}.md`);
  }

  for (const rel of [
    "references/protocols/initialization-flow.md",
    "references/protocols/drafting-spec.md",
    "references/protocols/persona-update.md",
    "references/runtime-context/SOUL.template.md",
    "references/runtime-context/template-pack.md",
    "references/runtime-context/persona-profile-consumption-guide.md",
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, rel)), true, `Missing ${rel}`);
  }
});

test("scripts/mbti-lookup.js works via CLI and CJS require", () => {
  const scriptPath = path.join(repoRoot, "scripts", "mbti-lookup.js");
  const okRun = spawnSync(process.execPath, [scriptPath, "intj"], { encoding: "utf8" });
  assert.equal(okRun.status, 0, okRun.stderr);
  const parsed = JSON.parse(okRun.stdout);
  assert.equal(parsed.human_mbti, "INTJ");
  assert.equal(parsed.recommended, "ENFP");

  const badRun = spawnSync(process.execPath, [scriptPath, "XXXX"], { encoding: "utf8" });
  assert.notEqual(badRun.status, 0);
});

test("resolvePersonaPluginConfig validates defaults, bounds, types, and matches openclaw.plugin.json configSchema", () => {
  const { resolvePersonaPluginConfig } = require("../dist/src/plugin_metadata.js");
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "openclaw.plugin.json"), "utf8"));
  const schemaProps = manifest.configSchema.properties;

  const defaults = resolvePersonaPluginConfig();
  assert.deepEqual(Object.keys(defaults).sort(), Object.keys(schemaProps).filter(key => key !== "receiptTtlMs").sort());
  for (const [key, prop] of Object.entries(schemaProps)) {
    assert.equal(defaults[key], prop.default, `Default mismatch for config key "${key}"`);
  }

  const custom = resolvePersonaPluginConfig({
    enablePromptInjection: false,
    enableInteractionPreferences: false,
    ownerDeviceId: "a".repeat(64),
    enableLlmQualityReview: true,
    llmReviewTimeoutMs: 5000,
    llmSynthesisTimeoutMs: 70000,
  });
  assert.deepEqual(custom, {
    enablePromptInjection: false,
    enableInteractionPreferences: false,
    ownerDeviceId: "a".repeat(64),
    enableLlmQualityReview: true,
    llmReviewTimeoutMs: 5000,
    llmSynthesisTimeoutMs: 70000,
  });

  assert.throws(() => resolvePersonaPluginConfig([]), /must be an object/);
  assert.throws(() => resolvePersonaPluginConfig({ unknownField: true }), /unknown configuration field/);
  assert.throws(() => resolvePersonaPluginConfig({ enablePromptInjection: "true" }), /must be a boolean/);
  assert.equal(defaults.enableInteractionPreferences, true);
  assert.equal(defaults.enableLlmQualityReview, true);
  for (const v of [4999, 180001, "60000"]) assert.throws(() => resolvePersonaPluginConfig({ llmSynthesisTimeoutMs: v }));
  assert.throws(() => resolvePersonaPluginConfig({ enableInteractionPreferences: "true" }), /must be a boolean/);
  for (const ownerDeviceId of [null, true, ["device"], "*", "  ", "0".repeat(63), "g".repeat(64)]) {
    assert.throws(() => resolvePersonaPluginConfig({ ownerDeviceId }), /ownerDeviceId/);
  }
  assert.throws(() => resolvePersonaPluginConfig({ enableLlmQualityReview: 1 }), /must be a boolean/);
  assert.throws(() => resolvePersonaPluginConfig({ llmReviewTimeoutMs: 500 }), /between 1000 and 60000/);
  assert.throws(() => resolvePersonaPluginConfig({ llmReviewTimeoutMs: 60001 }), /between 1000 and 60000/);
  assert.throws(() => resolvePersonaPluginConfig({ llmReviewTimeoutMs: 5000.5 }), /integer/);
  assert.deepEqual(resolvePersonaPluginConfig({ receiptTtlMs: 60000 }), defaults);
});

test("package.json files whitelist contains only existing required runtime paths", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0);
  for (const entry of pkg.files) {
    assert.equal(
      fs.existsSync(path.join(repoRoot, entry)),
      true,
      `package.json files entry missing on disk: ${entry}`,
    );
  }
  for (const required of [
    "dist",
    "docs",
    "openclaw.plugin.json",
    "SKILL.md",
    "scripts/mbti-lookup.js",
    "scripts/package.json",
  ]) {
    assert.ok(pkg.files.includes(required), `package.json files missing required entry: ${required}`);
  }
});

test("bundled Skill routes managed updates through the plugin and leaves avatars to the user", () => {
  const read = (file) => fs.readFileSync(path.join(repoRoot, file), "utf8");
  const skill = read("SKILL.md");
  const update = read("references/protocols/persona-update.md");
  const drafting = read("references/protocols/drafting-spec.md");
  const consumer = read("references/runtime-context/persona-profile-consumption-guide.md");
  const soul = read("references/runtime-context/SOUL.template.md");
  assert.match(skill, /persona_interview_advance/);
  assert.match(skill, /禁止在工具失败时改用直接写入/);
  assert.match(skill, /\/persona recover/);
  assert.match(update, /persona\.effect\.prepare[\s\S]*persona\.effect\.commit/);
  assert.match(update, /禁止直接写入 PROFILE 或 IDENTITY/);
  assert.match(update, /独立 Skill 只能提供建议/);
  assert.match(update, /persona_apply_change/);
  for (const text of [skill, update, read("references/protocols/initialization-flow.md")]) {
    assert.doesNotMatch(text, /owner_and_host_approval_required|persona_propose_change|draft_id|\/persona (generate|approve)/);
  }
  assert.match(soul, /语气示例[\s\S]*不能当作当下事实/);
  assert.doesNotMatch(soul, /persona_apply_change|persona_interview_advance|\/persona /);
  assert.match(consumer, /禁止直接回写受管文件/);
  for (const text of [skill, update, drafting, soul, consumer, read("README.md"), read("README_ZH.md")]) {
    assert.doesNotMatch(text, /avatar_missing|avatar_prompt_seed|^- Avatar:/im);
  }
});

test("offline fixtures keep the v2 wire sample and offer a real four-file v3 sample separately", t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "zy-export-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  for (const version of [2, 3]) {
    const file = path.join(work, String(version) + ".json");
    const result = spawnSync(process.execPath, [
      "scripts/integration/export_interaction_fixture.mjs", file, ...(version === 3 ? ["--v3"] : []),
    ], { cwd: repoRoot, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const row = JSON.parse(fs.readFileSync(file, "utf8"));
    if (version === 2) {
      assert.deepEqual(Object.keys(row), ["draft", "legacyDraft", "partial", "menus"]);
      assert.ok(row.legacyDraft.projections.memory);
    } else {
      assert.equal(row.version, 3);
      assert.deepEqual(Object.keys(row.files).sort(), ["IDENTITY.md", "SOUL.md", "USER.md", "persona/PERSONA_PROFILE.md"]);
      assert.match(row.files["USER.md"], /closeness_preference/);
      assert.doesNotMatch(row.files["persona/PERSONA_PROFILE.md"], /closeness_preference/);
      assert.doesNotMatch(JSON.stringify(row), /PRIVATE_USER|PRIVATE_NOTE/);
    }
  }
});
