// Install the actual tarball in isolation, check its registration, then test two Gateway sessions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyGateway, verifyRestart } from "./integration/gateway_cases.mjs";
import { withGatewaySession } from "./integration/gateway_session.mjs";
import { buildIsolatedEnv, pluginId } from "./integration/host_config.mjs";
import { runHostProbe } from "./integration/host_probe.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "..");

function readNpmPackFilename(stdout) {
  const text = String(stdout || "");
  const starts = [text.indexOf("["), text.indexOf("{")].filter((i) => i >= 0);
  assert.ok(starts.length > 0, `npm pack --json produced no JSON: ${text.slice(0, 400)}`);
  const parsed = JSON.parse(text.slice(Math.min(...starts)));
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed?.filename
      ? [parsed]
      : Object.values(parsed ?? {});
  const filename = entries.find((e) => e && typeof e.filename === "string")?.filename;
  assert.ok(filename, `npm pack --json missing filename: ${text.slice(0, 400)}`);
  return filename;
}

if (process.argv.includes("--probe")) {
  const [hostRoot, pluginRoot, workspaceDir] = process.argv.slice(-3);
  await runHostProbe(hostRoot, pluginRoot, workspaceDir);
  process.exit(0);
}

// Main orchestrator
const hostRoot = path.resolve(
  process.env.OPENCLAW_PACKAGE_ROOT || path.join(repoRoot, "node_modules", "openclaw"),
);
const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, "package.json"), "utf8")).version;
console.log("[integration] OpenClaw " + hostVersion);
const pluginApiRange = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"))
  .openclaw?.compat?.pluginApi;
const semver = createRequire(path.join(hostRoot, "package.json"))("semver");
assert.ok(
  semver.satisfies(hostVersion, pluginApiRange, { includePrerelease: true }),
  `OpenClaw host ${hostVersion} does not satisfy ${pluginApiRange}`,
);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v3-openclaw-int-"));
const workspaceDir = path.join(tempDir, "agents", "main");
const stateDir = path.join(tempDir, "state");
const configPath = path.join(tempDir, "openclaw.json");
const token = randomUUID();
try {
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(path.join(tempDir, 'agents', 'explicit-workspace'));
  fs.mkdirSync(stateDir, { recursive: true });
  // 1. npm pack
  const npmCli = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
  ].find((p) => p && fs.existsSync(p));
  assert.ok(npmCli, "npm CLI not found");

  const packed = spawnSync(
    process.execPath,
    [npmCli, "pack", "--ignore-scripts", "--json", "--pack-destination", tempDir],
    { cwd: repoRoot, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  if (packed.error) throw packed.error;
  assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
  const tarballPath = path.join(tempDir, readNpmPackFilename(packed.stdout));
  assert.equal(fs.existsSync(tarballPath), true, `Tarball not found: ${tarballPath}`);
  console.log(`[integration] Packed tarball: ${path.basename(tarballPath)}`);

  // 2. Real `openclaw plugins install <tgz> --accept-capabilities --force` in isolated env
  const env = buildIsolatedEnv(tempDir, stateDir, configPath, token);
  const installed = spawnSync(
    process.execPath,
    [
      path.join(hostRoot, "openclaw.mjs"),
      "plugins",
      "install",
      tarballPath,
      "--accept-capabilities",
      "--force",
    ],
    { cwd: workspaceDir, env, encoding: "utf8", timeout: 180_000, windowsHide: true },
  );
  if (installed.error) throw installed.error;
  assert.equal(
    installed.status,
    0,
    `openclaw plugins install failed (${installed.status}):\nSTDOUT:\n${installed.stdout}\nSTDERR:\n${installed.stderr}`,
  );
  console.log("[integration] openclaw plugins install --accept-capabilities succeeded.");

  const installedPluginRoot = path.join(stateDir, "extensions", pluginId);
  assert.equal(
    fs.existsSync(path.join(installedPluginRoot, "openclaw.plugin.json")),
    true,
    `Installed plugin not found at ${installedPluginRoot}`,
  );
  const icon = fs.readFileSync(path.join(installedPluginRoot, "assets", "icon.png"));
  assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.ok(icon.length <= 512 * 1024, "ClawHub catalog icon exceeds 512 KiB");

  // 3. Layer 1: In-process host probe using the installed plugin directory
  const probe = spawnSync(
    process.execPath,
    [scriptPath, "--probe", hostRoot, installedPluginRoot, workspaceDir],
    { cwd: tempDir, env, stdio: "inherit", timeout: 240_000, windowsHide: true },
  );
  if (probe.error) throw probe.error;
  assert.equal(probe.status, 0, "Layer 1 host probe failed");

  const gateway = { hostRoot, workspaceDir, env, configPath, token, pluginRoot: installedPluginRoot };
  const previous = await withGatewaySession(gateway, (session) => verifyGateway(session, workspaceDir, token));
  await withGatewaySession(gateway, (session) => verifyRestart(session, workspaceDir, previous));
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
