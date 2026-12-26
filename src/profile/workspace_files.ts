import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WORKSPACE_TARGET_PATHS } from "../types/persona_contract";
import type {
  PersonaContractV1,
  DraftSnapshot,
  PendingInitialization,
  PersonaWorkspaceDraftFiles,
  RelocationPatch,
  WorkspaceTarget,
} from "../types/persona_contract";
import {
  extractIdentityFields,
  patchIdentityManagedFields,
  patchIdentityRelocation,
} from "./identity_card";
import { renderPersonaProfileMarkdown } from "./profile_markdown";

export { WORKSPACE_TARGET_PATHS };

export function resolveWorkspaceFilePath(workspaceDir: string, relativePath: string): string {
  return path.join(workspaceDir, ...relativePath.split("/"));
}

/** One synchronous, same-directory replacement. The projection queue owns backoff. */
export function atomicWriteTextFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch (cleanupError) {
      // Do not retry a locked write while an untracked copy of the draft remains.
      const message = error instanceof Error ? error.message : String(error);
      throw new AggregateError(
        [error, cleanupError],
        `${message}. Could not remove temporary file ${path.basename(tmpPath)}`,
      );
    }
    throw error;
  }
}

export function readTextFileIfExists(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export function listExistingWorkspaceTargets(workspaceDir: string): string[] {
  return WORKSPACE_TARGET_PATHS.filter((rel) => {
    try {
      fs.lstatSync(resolveWorkspaceFilePath(workspaceDir, rel));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  });
}

export function draftDigest(files: PersonaWorkspaceDraftFiles): string {
  return crypto.createHash("sha256")
    .update(JSON.stringify(WORKSPACE_TARGET_PATHS.map((target) =>
      target === "IDENTITY.md" ? extractIdentityFields(files[target]) : files[target],
    ))).digest("hex");
}

function targetDigest(target: WorkspaceTarget, text: string | undefined): string {
  // Changes to third-party identity fields must never block a retry or enter retained storage.
  const managed = target === "IDENTITY.md" ? JSON.stringify(extractIdentityFields(text ?? "")) : text;
  return managed === undefined ? "missing" : crypto.createHash("sha256").update(managed).digest("hex");
}

export function planInitialization(
  workspaceDir: string,
  files: PersonaWorkspaceDraftFiles,
  mode: PendingInitialization["mode"],
  interview: PendingInitialization["interview"],
): PendingInitialization {
  const previous: PendingInitialization["previous_digests"] = {};
  for (const name of WORKSPACE_TARGET_PATHS) {
    previous[name] = targetDigest(name, readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, name)));
  }
  return {
    mode,
    interview,
    draft_digest: draftDigest(files),
    remaining: [...WORKSPACE_TARGET_PATHS],
    previous_digests: previous,
    identity_text: patchIdentityManagedFields("", extractIdentityFields(files["IDENTITY.md"])),
    user_text: files["USER.md"],
  };
}

export function writeProfile(
  workspaceDir: string,
  record: { contract: PersonaContractV1; revision: number; updated_at: string },
): void {
  atomicWriteTextFile(
    resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md"),
    renderPersonaProfileMarkdown(record.contract, record),
  );
}

export function writeInitializationTarget(
  workspaceDir: string,
  target: WorkspaceTarget,
  record: { contract: PersonaContractV1; revision: number; updated_at: string },
  snapshot: DraftSnapshot,
  plan: PendingInitialization,
): void {
  const filePath = resolveWorkspaceFilePath(workspaceDir, target);
  const existing = readTextFileIfExists(filePath);
  let text: string;
  if (target === "persona/PERSONA_PROFILE.md") {
    text = renderPersonaProfileMarkdown(record.contract, record);
  } else if (target === "IDENTITY.md") {
    text = patchIdentityManagedFields(existing ?? "", extractIdentityFields(plan.identity_text));
  } else {
    const seeds = { "SOUL.md": snapshot.soul_text, "MEMORY.md": snapshot.memory_text, "USER.md": plan.user_text };
    text = seeds[target].replace(/\r\n/g, "\n").replace(/\n*$/, "\n");
  }
  if (text === existing) return; // The previous rename may have succeeded before its checkpoint.
  if (targetDigest(target, existing) !== plan.previous_digests[target]) {
    throw new Error(`${target} changed since approval. Back up and restore its previous content before retrying.`);
  }
  atomicWriteTextFile(filePath, text);
}

export function writeRelocation(workspaceDir: string, patch: RelocationPatch): void {
  const identityPath = resolveWorkspaceFilePath(workspaceDir, "IDENTITY.md");
  const existing = readTextFileIfExists(identityPath);
  if (existing === undefined) throw new Error("IDENTITY.md is missing. Restore it before retrying.");
  atomicWriteTextFile(identityPath, patchIdentityRelocation(existing, {
    city: patch.city,
    homeCountry: patch.country,
    homeTimezone: patch.timezone,
  }));
}

export interface WorkspaceFileInspection {
  path: string;
  exists: boolean;
  bytes: number;
  policy: "managed_export" | "managed_fields_only" | "unlocked_seed";
}

export function inspectWorkspaceFiles(workspaceDir: string): WorkspaceFileInspection[] {
  const policyByPath: Record<WorkspaceTarget, WorkspaceFileInspection["policy"]> = {
    "persona/PERSONA_PROFILE.md": "managed_export",
    "IDENTITY.md": "managed_fields_only",
    "SOUL.md": "unlocked_seed",
    "MEMORY.md": "unlocked_seed",
    "USER.md": "unlocked_seed",
  };

  return WORKSPACE_TARGET_PATHS.map((rel) => {
    const full = resolveWorkspaceFilePath(workspaceDir, rel);
    try {
      const stat = fs.statSync(full);
      return { path: rel, exists: stat.isFile(), bytes: stat.size, policy: policyByPath[rel] };
    } catch {
      return { path: rel, exists: false, bytes: 0, policy: policyByPath[rel] };
    }
  });
}
