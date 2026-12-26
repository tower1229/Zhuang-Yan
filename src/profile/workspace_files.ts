import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  PersonaContractV1,
  PersonaPatchV1,
  PersonaWorkspaceDraftFiles,
} from "../types/persona_contract";
import {
  extractIdentityFields,
  patchIdentityManagedFields,
  patchIdentityRelocation,
} from "./identity_card";
import { renderPersonaProfileMarkdown } from "./profile_markdown";

const WORKSPACE_TARGET_PATHS = [
  "persona/PERSONA_PROFILE.md",
  "SOUL.md",
  "MEMORY.md",
  "IDENTITY.md",
  "USER.md",
] as const;

export function resolveWorkspaceFilePath(workspaceDir: string, relativePath: string): string {
  return path.join(workspaceDir, ...relativePath.split("/"));
}

const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function renameSyncWithRetry(src: string, dest: string, maxAttempts = 4): void {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (attempt < maxAttempts - 1 && code && TRANSIENT_RENAME_CODES.has(code)) {
        // Brief synchronous spin wait (<= 30ms) for transient Windows NTFS indexer/reader handles.
        const until = Date.now() + 10 * (attempt + 1);
        while (Date.now() < until) {
          // wait
        }
        continue;
      }
      throw error;
    }
  }
}

/**
 * Windows-safe atomic UTF-8 text write using same-directory temp file + rename with transient lock retry.
 * Never touches POSIX chmod bits.
 */
export function atomicWriteTextFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    renameSyncWithRetry(tmpPath, filePath);
  } catch (error) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore best-effort cleanup failure.
    }
    throw error;
  }
}

export function readTextFileIfExists(filePath: string): string | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

export function listExistingWorkspaceTargets(workspaceDir: string): string[] {
  return WORKSPACE_TARGET_PATHS.filter((rel) =>
    fs.existsSync(resolveWorkspaceFilePath(workspaceDir, rel)),
  );
}

/**
 * Writes the 5 files on initialization or rebuild:
 * - persona/PERSONA_PROFILE.md: authoritative managed export (with revision metadata)
 * - SOUL.md, MEMORY.md, USER.md: initial seeds (completely unlocked afterwards)
 * - IDENTITY.md: surgical managed-field patch preserving existing Avatar: and third-party lines
 */
export function writeInitializationWorkspaceFiles(params: {
  workspaceDir: string;
  files: PersonaWorkspaceDraftFiles;
  contract: PersonaContractV1;
  revision: number;
  updatedAt: string;
}): string[] {
  const { workspaceDir, files, contract, revision, updatedAt } = params;
  const written: string[] = [];

  const profilePath = resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md");
  const profileContent = renderPersonaProfileMarkdown(contract, {
    revision,
    updated_at: updatedAt,
  });
  atomicWriteTextFile(profilePath, profileContent);
  written.push("persona/PERSONA_PROFILE.md");

  for (const rel of ["SOUL.md", "MEMORY.md", "USER.md"] as const) {
    const targetPath = resolveWorkspaceFilePath(workspaceDir, rel);
    const normalized = files[rel].replace(/\r\n/g, "\n").replace(/\n*$/, "\n");
    atomicWriteTextFile(targetPath, normalized);
    written.push(rel);
  }

  const identityPath = resolveWorkspaceFilePath(workspaceDir, "IDENTITY.md");
  const existingIdentity = readTextFileIfExists(identityPath) ?? "";
  const incomingFields = extractIdentityFields(files["IDENTITY.md"]);
  const patchedIdentity = patchIdentityManagedFields(existingIdentity, {
    ...incomingFields,
    name: incomingFields.name ?? contract.rich?.display_name,
    age: incomingFields.age ?? contract.rich?.age,
    gender: incomingFields.gender ?? contract.rich?.gender,
    city: incomingFields.city ?? contract.identity.home_city,
    homeCountry: incomingFields.homeCountry ?? contract.identity.home_country,
    homeTimezone: incomingFields.homeTimezone ?? contract.identity.home_timezone,
    language: incomingFields.language ?? contract.rich?.primary_language,
    mbti: incomingFields.mbti ?? contract.rich?.mbti,
  });
  atomicWriteTextFile(identityPath, patchedIdentity);
  written.push("IDENTITY.md");

  return written;
}

/**
 * Checks whether the workspace IDENTITY.md is missing a usable Avatar reference.
 * Returns true when Avatar is absent, empty, a template placeholder, or points to a non-existent local file.
 */
export function isWorkspaceAvatarMissing(
  workspaceDir: string,
  identityContent?: string,
): boolean {
  const content =
    identityContent ??
    readTextFileIfExists(resolveWorkspaceFilePath(workspaceDir, "IDENTITY.md")) ??
    "";
  const avatar = extractIdentityFields(content).avatar?.trim();
  if (!avatar) return true;
  if (/^https?:\/\//i.test(avatar)) return false;
  if (/^\{.*\}$|^<.*>$/u.test(avatar)) return true;
  try {
    const resolved = path.resolve(workspaceDir, avatar);
    return !fs.statSync(resolved).isFile();
  } catch {
    return true;
  }
}

/**
 * Syncs workspace snapshots after a controlled PersonaPatchV1 commit (all 6 closed domains:
 * relocation, career_change, durable_rhythm_change, appearance_style_shift,
 * living_environment_change, durable_habit_change):
 * - Always exports updated persona/PERSONA_PROFILE.md from authoritative PersonaContractV1
 * - On relocation, surgically updates City (and optional Country/Timezone) in IDENTITY.md
 *   WITHOUT touching Avatar: or any other lines
 * - Never touches MEMORY.md, USER.md, or SOUL.md
 */
export function syncEvolutionWorkspaceFiles(params: {
  workspaceDir: string;
  contract: PersonaContractV1;
  patch: PersonaPatchV1;
  revision: number;
  updatedAt: string;
}): string[] {
  const { workspaceDir, contract, patch, revision, updatedAt } = params;
  const synced: string[] = [];

  const profilePath = resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md");
  const profileContent = renderPersonaProfileMarkdown(contract, {
    revision,
    updated_at: updatedAt,
  });
  atomicWriteTextFile(profilePath, profileContent);
  synced.push("persona/PERSONA_PROFILE.md");

  if (patch.type === "relocation") {
    const identityPath = resolveWorkspaceFilePath(workspaceDir, "IDENTITY.md");
    const existingIdentity = readTextFileIfExists(identityPath);
    if (existingIdentity !== undefined) {
      const updatedIdentity = patchIdentityRelocation(existingIdentity, {
        city: patch.city,
        homeCountry: patch.country,
        homeTimezone: patch.timezone,
      });
      atomicWriteTextFile(identityPath, updatedIdentity);
      synced.push("IDENTITY.md");
    }
  }

  return synced;
}

export interface WorkspaceFileInspection {
  path: string;
  exists: boolean;
  bytes: number;
  policy: "managed_export" | "managed_fields_only" | "unlocked_seed";
}

export function inspectWorkspaceFiles(workspaceDir: string): WorkspaceFileInspection[] {
  const policyByPath: Record<(typeof WORKSPACE_TARGET_PATHS)[number], WorkspaceFileInspection["policy"]> = {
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
