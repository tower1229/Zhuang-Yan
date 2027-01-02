#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "..");
const PLUGIN_ID = "persona-plugin";

const USAGE = [
  "Usage: npm run sync:local-openclaw -- [options]",
  "",
  "Options:",
  "  --no-build               Skip `npm run build` before packing",
  "  --dry-run                Build/pack and print the install plan without modifying OpenClaw",
  "  --enable                 Omit --no-enable when installing (default on fresh install)",
  "  --no-enable              Pass --no-enable to preserve existing plugin enablement (default on upgrade)",
  "  --restart                Run `openclaw gateway restart` after verifying installation",
  "  --state-dir <dir>        Override OPENCLAW_STATE_DIR (default: ~/.openclaw)",
  "  --config <file>          Override OPENCLAW_CONFIG_PATH (default: <state-dir>/openclaw.json)",
  "  --openclaw-mjs <file>    Explicit path to OpenClaw CLI openclaw.mjs entrypoint",
  "  -h, --help               Show this help message",
].join("\n");

function parseArgs(argv) {
  const options = {
    build: true,
    dryRun: false,
    restart: false,
    enableMode: "auto",
    stateDir: undefined,
    configPath: undefined,
    openclawMjs: undefined,
  };
  const valueFlags = new Map([
    ["--state-dir", "stateDir"],
    ["--config", "configPath"],
    ["--openclaw-mjs", "openclawMjs"],
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      return null;
    }
    if (arg === "--no-build") {
      options.build = false;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--restart") {
      options.restart = true;
    } else if (arg === "--enable") {
      if (options.enableMode === "no-enable") {
        throw new Error("Cannot combine --enable and --no-enable.");
      }
      options.enableMode = "enable";
    } else if (arg === "--no-enable") {
      if (options.enableMode === "enable") {
        throw new Error("Cannot combine --enable and --no-enable.");
      }
      options.enableMode = "no-enable";
    } else if (valueFlags.has(arg)) {
      const value = argv[++i];
      if (!value?.trim() || value.startsWith("-")) {
        throw new Error(`Missing value for ${arg}`);
      }
      options[valueFlags.get(arg)] = path.resolve(value);
    } else {
      throw new Error(`Unknown argument: ${arg}. Run with --help for supported flags.`);
    }
  }

  options.hasExplicitStateDir = options.stateDir !== undefined;
  options.hasExplicitConfigPath = options.configPath !== undefined;
  options.stateDir ??= path.resolve(
    process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), ".openclaw"),
  );
  options.configPath ??= path.resolve(
    process.env.OPENCLAW_CONFIG_PATH || path.join(options.stateDir, "openclaw.json"),
  );
  options.extensionDir = path.join(options.stateDir, "extensions", PLUGIN_ID);
  return options;
}

function resolveNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(path.dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const found = candidates.find((p) => p && path.basename(p) === "npm-cli.js" && fs.existsSync(p));
  if (!found) {
    throw new Error("Could not locate npm-cli.js alongside the current Node.js runtime.");
  }
  return found;
}

function resolveGlobalOpenClawMjs(explicitPath) {
  const override = explicitPath || process.env.OPENCLAW_MJS;
  if (override) {
    const resolved = path.resolve(override);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Explicit openclaw.mjs not found: ${resolved}`);
    }
    return resolved;
  }

  const nodeDir = path.dirname(process.execPath);
  const directCandidates = [
    path.join(nodeDir, "node_modules", "openclaw", "openclaw.mjs"),
    path.join(nodeDir, "..", "lib", "node_modules", "openclaw", "openclaw.mjs"),
  ];
  for (const candidate of directCandidates) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }

  const locator = process.platform === "win32" ? "where.exe" : "which";
  const lookup = spawnSync(locator, ["openclaw"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  if (lookup.status === 0 && lookup.stdout) {
    for (const rawLine of lookup.stdout.split(/\r?\n/)) {
      const binPath = rawLine.trim();
      if (!binPath) continue;
      const binDir = path.dirname(binPath);
      const neighborCandidates = [
        path.join(binDir, "node_modules", "openclaw", "openclaw.mjs"),
        path.join(binDir, "..", "lib", "node_modules", "openclaw", "openclaw.mjs"),
      ];
      for (const candidate of neighborCandidates) {
        if (fs.existsSync(candidate)) return path.resolve(candidate);
      }
      if (path.basename(binPath) === "openclaw.mjs" && fs.existsSync(binPath)) {
        return path.resolve(binPath);
      }
    }
  }

  throw new Error(
    "Could not locate global openclaw.mjs. Ensure OpenClaw is installed globally or pass --openclaw-mjs <path>.",
  );
}

function runNode(args, { cwd = repoRoot, env = process.env, capture = false, timeout = 180_000 } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    stdio: capture ? "pipe" : "inherit",
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`Command failed (${result.status}): ${detail || args.join(" ")}`);
  }
  return result.stdout ?? "";
}

function readNpmPackFilename(stdout) {
  const text = String(stdout || "");
  const starts = [text.indexOf("["), text.indexOf("{")].filter((i) => i >= 0);
  if (!starts.length) {
    throw new Error(`npm pack --json produced no JSON output: ${text.slice(0, 300)}`);
  }
  const parsed = JSON.parse(text.slice(Math.min(...starts)));
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed?.filename
      ? [parsed]
      : Object.values(parsed ?? {});
  const filename = entries.find((e) => e && typeof e.filename === "string")?.filename;
  if (!filename || path.basename(filename) !== filename || !filename.endsWith(".tgz")) {
    throw new Error(`Invalid tarball filename from npm pack: ${String(filename)}`);
  }
  return filename;
}

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function verifyInstalledArtifacts(extensionDir, expectedVersion) {
  const manifestPath = path.join(extensionDir, "openclaw.plugin.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Installed plugin manifest not found at ${manifestPath}`);
  }
  const installedManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (installedManifest.id !== PLUGIN_ID || installedManifest.version !== expectedVersion) {
    throw new Error(
      `Installed manifest mismatch: expected ${PLUGIN_ID}@${expectedVersion}, got ${installedManifest.id}@${installedManifest.version}`,
    );
  }

  const verifiedSha256 = {};
  for (const rel of ["dist/index.js", "dist/src/tools/persona_tools.js"]) {
    const sourcePath = path.join(repoRoot, rel);
    const targetPath = path.join(extensionDir, rel);
    if (!fs.existsSync(targetPath)) {
      throw new Error(`Installed artifact missing: ${targetPath}`);
    }
    const sourceHash = sha256File(sourcePath);
    const targetHash = sha256File(targetPath);
    if (sourceHash !== targetHash) {
      throw new Error(
        `Installed artifact ${rel} does not match freshly built dist (${targetHash} !== ${sourceHash}).`,
      );
    }
    verifiedSha256[rel] = targetHash;
  }
  return verifiedSha256;
}

function sync(options) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "openclaw.plugin.json"), "utf8"));
  if (manifest.id !== PLUGIN_ID || manifest.version !== pkg.version) {
    throw new Error(
      `package.json (${pkg.version}) and openclaw.plugin.json (${manifest.id}@${manifest.version}) disagree.`,
    );
  }

  const npmCli = resolveNpmCli();
  const openclawMjs = resolveGlobalOpenClawMjs(options.openclawMjs);
  if (options.build) {
    runNode([npmCli, "run", "build"]);
  }

  const alreadyInstalled = fs.existsSync(path.join(options.extensionDir, "openclaw.plugin.json"));
  const useNoEnable =
    options.enableMode === "no-enable" ||
    (options.enableMode === "auto" && alreadyInstalled);

  // Stage inside repoRoot rather than os.tmpdir(): when OpenClaw Gateway runs
  // under a dedicated service user (e.g. OPENCL~1 on Windows), it cannot read
  // the caller's private %TEMP% directory, whereas repoRoot inherits readable ACLs.
  const tempDir = fs.mkdtempSync(path.join(repoRoot, ".openclaw-sync-tmp-"));
  try {
    fs.chmodSync(tempDir, 0o755);
    const packOut = runNode(
      [npmCli, "pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", tempDir],
      { capture: true, timeout: 60_000 },
    );
    const tarballName = readNpmPackFilename(packOut);
    const tarballPath = path.join(tempDir, tarballName);
    if (!fs.existsSync(tarballPath)) {
      throw new Error(`Packed tarball missing: ${tarballPath}`);
    }
    fs.chmodSync(tarballPath, 0o644);

    const installArgs = [
      "plugins",
      "install",
      tarballPath,
      "--force",
      ...(useNoEnable ? ["--no-enable"] : []),
      "--accept-capabilities",
    ];

    if (options.dryRun) {
      console.log(JSON.stringify({
        ok: true,
        dryRun: true,
        pluginId: PLUGIN_ID,
        version: pkg.version,
        openclawMjs,
        stateDir: options.stateDir,
        configPath: options.configPath,
        extensionDir: options.extensionDir,
        alreadyInstalled,
        installArgs: ["plugins", "install", `<staging>/${tarballName}`, ...installArgs.slice(3)],
      }, null, 2));
      return;
    }

    const childEnv = { ...process.env };
    if (options.hasExplicitStateDir) childEnv.OPENCLAW_STATE_DIR = options.stateDir;
    if (options.hasExplicitConfigPath) childEnv.OPENCLAW_CONFIG_PATH = options.configPath;

    runNode([openclawMjs, ...installArgs], { env: childEnv, capture: true, timeout: 180_000 });
    const verifiedSha256 = verifyInstalledArtifacts(options.extensionDir, pkg.version);

    let restarted = false;
    if (options.restart) {
      runNode([openclawMjs, "gateway", "restart"], { env: childEnv, capture: true, timeout: 60_000 });
      restarted = true;
    }

    console.log(JSON.stringify({
      ok: true,
      pluginId: PLUGIN_ID,
      version: pkg.version,
      stateDir: options.stateDir,
      configPath: options.configPath,
      extensionDir: options.extensionDir,
      verifiedSha256,
      restarted,
      nextStep: restarted ? null : "openclaw gateway restart",
    }, null, 2));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options) sync(options);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
