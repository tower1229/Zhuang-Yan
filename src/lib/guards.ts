export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = raw.trim().match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  try {
    const parsed: unknown = JSON.parse(fenced?.[1] ?? raw);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
