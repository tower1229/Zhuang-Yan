import { isPlainRecord } from "../lib/guards";

export const INTERACTION_MARKER = "[PERSONA_INTERACTION_V1]";

// Preserve provider-specific block metadata, tool declarations and message roles.
// Never search user messages for a placeholder or rewrite transcript history.
function appendText(value: unknown, guidance: string): unknown {
  if (typeof value === "string") {
    return value.trim() && !value.includes(INTERACTION_MARKER) ? value + "\n" + guidance : undefined;
  }
  if (!Array.isArray(value)) return;
  for (let i = value.length - 1; i >= 0; i--) {
    const part: unknown = value[i];
    if (!isPlainRecord(part) || typeof part.text !== "string" ||
        (part.type !== undefined && part.type !== "text" && part.type !== "input_text")) continue;
    const text = appendText(part.text, guidance);
    if (!text) return;
    const blocks = value.slice();
    blocks[i] = { ...part, text };
    return blocks;
  }
}

function updateInstruction(record: Record<string, unknown>, key: string, guidance: string) {
  const instruction = record[key];
  if (isPlainRecord(instruction)) {
    const parts = appendText(instruction.parts, guidance);
    return parts ? { ...record, [key]: { ...instruction, parts } } : undefined;
  }
  const content = appendText(instruction, guidance);
  return content ? { ...record, [key]: content } : undefined;
}

/** Supported embedded formats only. Unknown envelopes pass through unchanged. */
export function withInteractionGuidance(payload: unknown, guidance: string): unknown {
  if (!isPlainRecord(payload)) return;
  for (const key of ["system_instruction", "systemInstruction", "instructions", "system"]) {
    if (!Object.hasOwn(payload, key)) continue;
    return updateInstruction(payload, key, guidance);
  }
  const config = payload.config;
  if (isPlainRecord(config) && Object.hasOwn(config, "systemInstruction")) {
    const updated = updateInstruction(config, "systemInstruction", guidance);
    return updated ? { ...payload, config: updated } : undefined;
  }
  for (const key of ["messages", "input"]) {
    const messages = payload[key];
    if (!Array.isArray(messages)) continue;
    const index = messages.findIndex((msg) => msg?.role === "system" || msg?.role === "developer");
    if (index < 0) continue;
    const content = updateInstruction(messages[index], "content", guidance);
    if (!content) return;
    const copy = messages.slice();
    copy[index] = content;
    return { ...payload, [key]: copy };
  }
}
