import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_USER_MD_BYTES } from "../contracts/support_reception";
import { LEGACY_TARGETS, WORKSPACE_TARGET_PATHS, type WorkspaceTarget } from "../types/persona_contract";

export { WORKSPACE_TARGET_PATHS };

export const hash = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
export const stamp = (value: unknown) => hash(JSON.stringify(value));
export const maxBytes = (name: WorkspaceTarget) => name === "USER.md" ? MAX_USER_MD_BYTES : 1024 * 1024;

export interface WorkspaceFile {
  text?: string;
  identity?: string;
}

function sameDirectoryPath(requested: string, physical: string) {
  if (process.platform !== "win32") return requested === physical;

  // Windows expands short names in realpath. A junction can lead to the
  // same leaf, so check each differing ancestor without following links.
  while (requested.toLowerCase() !== physical.toLowerCase()) {
    const parent = path.dirname(requested);
    const realParent = path.dirname(physical);
    if (parent === requested || realParent === physical) return false;
    const entry = fs.lstatSync(requested, { bigint: true });
    const target = fs.lstatSync(physical, { bigint: true });
    if (!entry.isDirectory() || !target.isDirectory() || entry.ino === 0n ||
        entry.dev !== target.dev || entry.ino !== target.ino) return false;
    requested = parent;
    physical = realParent;
  }
  return true;
}

export function canonicalDirectory(dir: string) {
  if (!path.isAbsolute(dir) || !fs.lstatSync(dir).isDirectory()) throw new Error("Unverified workspace");
  const real = path.resolve(fs.realpathSync.native(dir));
  if (!sameDirectoryPath(path.resolve(dir), real)) throw new Error("Workspace link");
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function checkedPath(dir: string, name: WorkspaceTarget, create = false) {
  if (!LEGACY_TARGETS.includes(name)) throw new Error("Unknown workspace target");
  const root = canonicalDirectory(dir);
  const file = path.join(root, name);
  const parent = path.dirname(file);
  if (parent !== root) {
    if (create && !fs.existsSync(parent)) fs.mkdirSync(parent, { mode: 0o700 });
    if (fs.lstatSync(parent, { throwIfNoEntry: false })) canonicalDirectory(parent);
  }
  return file;
}

export function listExistingWorkspaceTargets(dir: string) {
  return WORKSPACE_TARGET_PATHS.filter((name) => !!fs.lstatSync(checkedPath(dir, name), { throwIfNoEntry: false }));
}

function fingerprint(st: fs.BigIntStats) {
  if (!st.isFile() || st.nlink !== 1n) throw new Error("Unsafe link or non-regular file");
  return `${st.dev}:${st.ino}:${st.size}:${st.ctimeNs}:${st.mtimeNs}`;
}

function readBounded(file: string, limit: number): WorkspaceFile {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return {};
  const identity = fingerprint(stat);
  if (stat.size > limit) throw new Error("Workspace target exceeds size limit");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const verify = () => {
      if (fingerprint(fs.fstatSync(fd, { bigint: true })) !== identity ||
          fingerprint(fs.lstatSync(file, { bigint: true })) !== identity) throw new Error("File changed during read");
    };
    verify();
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw new Error("Incomplete read");
      offset += n;
    }
    verify();
    return { identity, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
  } finally {
    fs.closeSync(fd);
  }
}

export function readTarget(dir: string, name: WorkspaceTarget) {
  return readBounded(checkedPath(dir, name), maxBytes(name));
}

export function readWorkspaceUser(dir: string): { status: "ok"; text: string } |
  { status: "missing" | "outside_link" | "read_error"; text?: undefined } {
  try {
    const { text } = readTarget(dir, "USER.md");
    return text === undefined ? { status: "missing" } : { status: "ok", text };
  } catch (error) {
    return { status: String(error).includes("link") ? "outside_link" : "read_error" };
  }
}

function createPrivate(file: string, content: string) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function replaceTarget(dir: string, name: WorkspaceTarget, previous: WorkspaceFile, text: string) {
  if (Buffer.byteLength(text) > maxBytes(name)) throw new Error("Workspace target exceeds size limit");
  const file = checkedPath(dir, name, true);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomUUID()}.tmp`);
  let created = false;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, text, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (readBounded(tmp, maxBytes(name)).text !== text) throw new Error("Staged content mismatch");
    const now = readTarget(dir, name);
    if (now.identity !== previous.identity || now.text !== previous.text) throw new Error("Concurrent edit");
    fs.renameSync(tmp, file);
    created = false;
    if (readTarget(dir, name).text !== text) throw new Error("Unverified replacement");
  } catch (error) {
    if (created) {
      try { fs.unlinkSync(tmp); }
      catch (cleanup) {
        throw new AggregateError([error, cleanup], "replace failed, inspect " + path.basename(tmp));
      }
    }
    throw error;
  }
}

/** Preserve the exact superseded text outside the standard bootstrap names. */
export function preserveTarget(dir: string, name: WorkspaceTarget, expected: string) {
  const text = readTarget(dir, name).text;
  if (text === undefined || hash(text) !== expected) throw new Error("Backup source changed");
  const parent = path.dirname(checkedPath(dir, "persona/PERSONA_PROFILE.md", true));
  const dest = path.join(parent, `.backup-${path.basename(name)}-${expected}`);
  if (!fs.lstatSync(dest, { throwIfNoEntry: false })) createPrivate(dest, text);
  if (readBounded(dest, maxBytes(name)).text !== text) throw new Error("Unverified backup");
  return path.basename(dest);
}
