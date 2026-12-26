import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";

export interface KeyedStoreEntry<T> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt?: number;
}

export interface KeyedStoreObservation<T> {
  value: T | undefined;
  comparison: string;
}

export type KeyedStoreCompareIntent<T> =
  | { operation: "update"; action: "set"; value: T; ttlMs?: number }
  | { operation: "update" | "delete"; action: "keep" }
  | { operation: "delete"; action: "delete" };

export type KeyedStoreCompareResult<T> =
  | { status: "applied" | "unchanged" }
  | { status: "conflict"; current: KeyedStoreObservation<T> };

export interface KeyedStoreV2Like<T> {
  register(key: string, value: T, opts?: { ttlMs?: number }): Promise<void>;
  lookup(key: string): Promise<T | undefined>;
  delete(key: string): Promise<boolean>;
  entries(): Promise<KeyedStoreEntry<T>[]>;
  observe(key: string): Promise<KeyedStoreObservation<T>>;
  compareAndApply(
    key: string,
    comparison: string,
    intent: KeyedStoreCompareIntent<T>,
  ): Promise<KeyedStoreCompareResult<T>>;
  clear(): Promise<void>;
}

/**
 * Deterministic in-memory KeyedStoreV2 implementation for unit and contract tests.
 * Supports atomic observe + compareAndApply CAS semantics and TTL expiry.
 */
export function createInMemoryKeyedStoreV2<T>(): KeyedStoreV2Like<T> {
  const rows = new Map<
    string,
    { value: T; createdAt: number; version: number; expiresAt?: number }
  >();

  function liveRow(key: string) {
    const row = rows.get(key);
    if (!row) return undefined;
    if (typeof row.expiresAt === "number" && row.expiresAt <= Date.now()) {
      rows.delete(key);
      return undefined;
    }
    return row;
  }

  return {
    async register(key, value, opts) {
      const existing = liveRow(key);
      const now = Date.now();
      rows.set(key, {
        value: structuredClone(value),
        createdAt: existing?.createdAt ?? now,
        version: (existing?.version ?? 0) + 1,
        expiresAt: typeof opts?.ttlMs === "number" ? now + opts.ttlMs : undefined,
      });
    },

    async lookup(key) {
      const row = liveRow(key);
      return row ? structuredClone(row.value) : undefined;
    },

    async delete(key) {
      return rows.delete(key);
    },

    async entries() {
      const result: KeyedStoreEntry<T>[] = [];
      for (const [key] of rows) {
        const row = liveRow(key);
        if (row) {
          result.push({
            key,
            value: structuredClone(row.value),
            createdAt: row.createdAt,
            expiresAt: row.expiresAt,
          });
        }
      }
      return result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },

    async observe(key) {
      const row = liveRow(key);
      return {
        value: row ? structuredClone(row.value) : undefined,
        comparison: row ? `v:${row.version}` : "missing",
      };
    },

    async compareAndApply(key, comparison, intent) {
      const row = liveRow(key);
      const currentComparison = row ? `v:${row.version}` : "missing";
      if (currentComparison !== comparison) {
        return {
          status: "conflict",
          current: {
            value: row ? structuredClone(row.value) : undefined,
            comparison: currentComparison,
          },
        };
      }
      if (intent.action === "keep") {
        return { status: "unchanged" };
      }
      if (intent.action === "delete") {
        rows.delete(key);
        return { status: "applied" };
      }
      const now = Date.now();
      rows.set(key, {
        value: structuredClone(intent.value),
        createdAt: row?.createdAt ?? now,
        version: (row?.version ?? 0) + 1,
        expiresAt: typeof intent.ttlMs === "number" ? now + intent.ttlMs : undefined,
      });
      return { status: "applied" };
    },

    async clear() {
      rows.clear();
    },
  };
}

export function openRetainedKeyedStore<T>(
  api: OpenClawPluginApi,
  namespace: string,
): KeyedStoreV2Like<T> {
  try {
    if (typeof api.runtime?.state?.openKeyedStoreV2 === "function") {
      return api.runtime.state.openKeyedStoreV2<T>({
        namespace,
        retention: "retained",
      }) as unknown as KeyedStoreV2Like<T>;
    }
  } catch (error) {
    api.logger?.warn?.(
      `openKeyedStoreV2 unavailable for ${namespace}; using in-memory fallback: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return createInMemoryKeyedStoreV2<T>();
}

/**
 * Cross-platform (Windows + POSIX) workspace path normalization.
 * Never relies on process.env.HOME or POSIX permission bits.
 */
export function normalizeWorkspacePath(
  workspaceDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolved = path.resolve(workspaceDir);
  let canonical = resolved;
  try {
    canonical = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
  } catch {
    canonical = resolved;
  }
  const normalized = path.normalize(canonical).replace(/[\\/]+$/, (match, offset) => {
    if (offset === 0) return match;
    if (platform === "win32" && /^[A-Za-z]:[\\/]+$/.test(canonical)) return match;
    return "";
  });
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function buildWorkspaceScopeKey(
  workspaceDir: string,
  agentId = "main",
  platform: NodeJS.Platform = process.platform,
): string {
  const normalizedDir = normalizeWorkspacePath(workspaceDir, platform);
  const normalizedAgent = (agentId || "main").trim() || "main";
  const digest = crypto
    .createHash("sha256")
    .update(`${normalizedDir}\0${normalizedAgent}`)
    .digest("hex");
  return `persona:${digest}`;
}
