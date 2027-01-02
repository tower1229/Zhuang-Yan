import { reviewLabel } from "../interview/draft_view";
import { isPlainRecord } from "../lib/guards";
import { changeDraft } from "./persona_lifecycle_service";
import type { Workspace } from "../storage/lifecycle_records";
import { PROFILE, applyTarget, managedView, type WorkspaceDraft } from "../profile/workspace_draft";
import { preferencePreview } from "../profile/user_file";
import { hash, readTarget } from "../profile/workspace_files";
import type { StoredPersonaRecordV2 } from "../types/persona_contract";
import { hasPending } from "../storage/projection_recovery";
import { verifySources } from "./workspace_projection";

export function status(record?: StoredPersonaRecordV2) {
  const pending = hasPending(record);
  return {
    managed: !!record?.managed, revision: record?.revision ?? 0, pending,
    files: record?.pending_initialization?.remaining ?? record?.projection_recovery.plan?.targets.map((target) => target.name),
    host_loaded: "unknown",
  };
}

/** Use the same projection as a real change, without saving a proposal or issuing a ticket. */
export function previewChange(ws: Workspace, record: StoredPersonaRecordV2 | undefined, patch: unknown) {
  if (!record?.managed) throw new Error("unmanaged");
  if (hasPending(record)) throw new Error("pending_projection");
  const changes: { field: string; before: unknown; after: unknown }[] = [];
  let draft: WorkspaceDraft;
  try {
    draft = changeDraft(ws, record, Number.MAX_SAFE_INTEGER, "preview", record.revision, patch);
  } catch (error) {
    if ((error as Error).message === "No change") return { ...status(record), changes };
    if ((error as Error).message === "Invalid change") throw new Error("invalid_change");
    throw error;
  }
  const before = record.contract;
  const after = draft.contract;
  for (const group of Object.keys({ ...before, ...after }) as (keyof typeof before)[]) {
    const left = before[group], right = after[group];
    const from: Record<string, unknown> = isPlainRecord(left) ? left : {};
    const to: Record<string, unknown> = isPlainRecord(right) ? right : {};
    for (const key of Object.keys({ ...from, ...to })) {
      if (JSON.stringify(from[key]) !== JSON.stringify(to[key])) {
        changes.push({ field: group + "." + key, before: from[key] ?? null, after: to[key] ?? null });
      }
    }
  }
  return { ...status(record), changes, targets: draft.targets.map(target => target.name) };
}

export function diagnose(dir: string, record?: StoredPersonaRecordV2) {
  const baseline = record?.projection_recovery.baseline;
  const profile = readTarget(dir, PROFILE).text;
  const soul = readTarget(dir, "SOUL.md").text;
  const check = (text?: string, prior?: string) =>
    text === undefined ? "missing" : !prior ? "unknown" : hash(text) === prior ? "matched" : "edited";
  return {
    ...status(record), profile: check(profile, baseline?.[PROFILE]), soul: check(soul, baseline?.["SOUL.md"]),
    last_operation: record?.projection_recovery.last_receipt,
    retained_soul: record?.projection_recovery.retained_soul ? check(soul, record.projection_recovery.retained_soul.actual) : undefined,
    legacy_closeness: record?.contract.soul.closeness_preference,
  };
}

function display(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

export function difference(dir: string, draft: WorkspaceDraft) {
  verifySources(dir, draft);
  const english = draft.contract.rich?.primary_language === "en";
  const tr = (zh: string, en: string) => english ? en : zh;
  const heading = draft.kind === "init" ? tr("首次建档，尚无受管旧版", "First initialization, no previous managed version") :
    draft.kind === "rebuild" ? tr("重建草稿与当前文件的差异", "Rebuild draft compared with existing files") : draft.kind;
  const lines = [heading + " · v" + draft.revision];
  if (draft.review) lines.push(reviewLabel(draft.review, english));
  if (draft.warnings.length) lines.push(draft.warnings.join(", "));
  if (draft.review === "disabled" || draft.review === "unavailable") {
    lines.push(tr("穿搭、地点等语义仍未核实。", "Outfit, place and other meanings remain unverified."));
  }
  if (draft.warnings.includes("legacy_projection_needs_review")) {
    lines.push(tr("核对旧计划未完成的项目。", "Check the remaining files in the current diff."));
  }
  if (draft.warnings.includes("unverified_legacy_voice")) {
    lines.push(tr("旧 SOUL 草案未经核验。请逐项检查，或用 /persona review-legacy --keep-soul 保留当前文件。",
      "The old SOUL draft is unverified. Check it carefully, or retain your file with /persona review-legacy --keep-soul."));
  }
  if (draft.warnings.includes("retained_voice")) {
    lines.push(tr("保留现有 SOUL，旧来历和语气仍可能生效。", "Keeping SOUL may retain the earlier backstory and voice."));
  }
  if (draft.warnings.includes("remove_legacy_profile_closeness")) {
    lines.push(tr("新档将移除旧 PROFILE 的 closeness_preference，USER 里的变更另列。", "The new PROFILE drops legacy closeness_preference. USER changes are listed separately."));
  }
  if (draft.similarity !== undefined) {
    const percent = Math.round(draft.similarity * 100) + "%";
    lines.push(tr(`与上一次可比较的本地创作片段重合度 ${percent}，仅供参考。`, `Overlap with earlier local writing ${percent} (advisory only).`));
  }
  if (draft.effect) lines.push(tr("以下长期变化不影响当前活动。", "These durable changes leave current activity unchanged."), display(draft.effect));
  if (draft.supersedes) lines.push(tr("替代原操作 ", "Replaces ") + draft.supersedes);
  if (draft.retained?.length) lines.push(tr("保留当前内容 ", "Retained ") + draft.retained.join(", "));
  if (!draft.targets.length && draft.kind === "adopt") {
    lines.push(tr("只采纳当前 PROFILE，保留原文件。", "Adopt PROFILE and preserve the original file."), display(draft.contract));
  }
  for (const target of draft.targets) {
    lines.push("", target.name);
    if (target.carried) {
      lines.push(tr("沿用原来的变更范围和冲突检查。", "Keep the previous scope and conflict checks."));
      continue;
    }
    const before = readTarget(dir, target.name).text;
    if (target.backup) lines.push(tr("会先在 persona/ 下保留一份核验过的原文件副本，包含外部内容。", "Save a verified copy under persona/ first, including external content."));
    const after = applyTarget(target, before);
    lines.push(tr("原内容", "Before"), before === undefined ? "∅" : display(managedView(target, before)),
      tr("改动后", "After"), display(managedView(target, after)));
    if (target.name === "USER.md") {
      if (draft.warnings.includes("partial_preferences")) {
        lines.push(preferencePreview(before ?? "", target.update.fields, english));
      }
      lines.push(tr("其余用户字段和既有备注保持原样。", "Other user fields and existing notes stay unchanged."), display(target.update));
    }
  }
  return lines.join("\n");
}
