import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const syncScript = path.join(repoRoot, "scripts", "sync-local-openclaw.mjs");
const localOpenClawMjs = path.join(repoRoot, "node_modules", "openclaw", "openclaw.mjs");

function runSync(args, env = process.env) {
  return spawnSync(process.execPath, [syncScript, ...args], {
    cwd: repoRoot,
    env,
    encoding: "utf8",
    timeout: 180_000,
    windowsHide: true,
  });
}

function sha256(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

test("sync-local-openclaw supports --help and rejects unknown or conflicting flags", () => {
  const help = runSync(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /sync:local-openclaw/);

  const unknown = runSync(["--bogus-flag"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown argument/);

  const conflict = runSync(["--enable", "--no-enable"]);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Cannot combine/);
});

function listStagingDirs(dir) {
  return fs.readdirSync(dir).filter((name) => name.startsWith(".openclaw-sync-tmp-"));
}

test("sync-local-openclaw --dry-run validates pack without writing to target stateDir", (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zy-sync-dry-"));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const stateDir = path.join(tempRoot, "state");
  const configPath = path.join(stateDir, "openclaw.json");
  const res = runSync([
    "--no-build",
    "--dry-run",
    "--state-dir",
    stateDir,
    "--config",
    configPath,
    "--openclaw-mjs",
    localOpenClawMjs,
  ]);
  assert.equal(res.status, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.dryRun, true);
  assert.equal(summary.pluginId, "persona-plugin");
  assert.equal(summary.alreadyInstalled, false);
  assert.equal(fs.existsSync(stateDir), false);
  assert.deepEqual(listStagingDirs(repoRoot), []);
});

test("sync-local-openclaw installs fresh and force-overwrites stale extension with SHA-256 verification", (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zy-sync-install-"));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const stateDir = path.join(tempRoot, "state");
  const configPath = path.join(stateDir, "openclaw.json");
  fs.mkdirSync(stateDir, { recursive: true });
  const env = { ...process.env, OPENCLAW_HOME: tempRoot };

  // 1. Fresh install
  const fresh = runSync(
    [
      "--no-build",
      "--state-dir",
      stateDir,
      "--config",
      configPath,
      "--openclaw-mjs",
      localOpenClawMjs,
    ],
    env,
  );
  assert.equal(fresh.status, 0, `STDERR:\n${fresh.stderr}\nSTDOUT:\n${fresh.stdout}`);
  const freshSummary = JSON.parse(fresh.stdout);
  assert.equal(freshSummary.ok, true);
  assert.equal(freshSummary.restarted, false);
  assert.equal(freshSummary.nextStep, "openclaw gateway restart");

  const installedTools = path.join(stateDir, "extensions", "persona-plugin", "dist", "src", "tools", "persona_tools.js");
  const expectedToolsHash = sha256(path.join(repoRoot, "dist", "src", "tools", "persona_tools.js"));
  assert.equal(sha256(installedTools), expectedToolsHash);
  const source = fs.readFileSync(installedTools, "utf8");
  assert.doesNotMatch(source, /draft_id|persona_propose_change/);
  assert.match(source, /expected_revision/);
  assert.doesNotMatch(source, /projections\.soul/);
  assert.deepEqual(listStagingDirs(repoRoot), []);
  assert.deepEqual(listStagingDirs(path.join(stateDir, "extensions", "persona-plugin")), []);

  // 2. Simulate stale older plugin on disk and verify upgrade overwrites it via --force --no-enable
  fs.writeFileSync(installedTools, "// STALE_OLD_PLUGIN\n", "utf8");
  assert.notEqual(sha256(installedTools), expectedToolsHash);

  const upgrade = runSync(
    [
      "--no-build",
      "--state-dir",
      stateDir,
      "--config",
      configPath,
      "--openclaw-mjs",
      localOpenClawMjs,
    ],
    env,
  );
  assert.equal(upgrade.status, 0, `STDERR:\n${upgrade.stderr}\nSTDOUT:\n${upgrade.stdout}`);
  const upgradeSummary = JSON.parse(upgrade.stdout);
  assert.equal(upgradeSummary.ok, true);
  assert.equal(upgradeSummary.verifiedSha256["dist/src/tools/persona_tools.js"], expectedToolsHash);
  assert.equal(sha256(installedTools), expectedToolsHash);
  assert.deepEqual(listStagingDirs(repoRoot), []);
});
