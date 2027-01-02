import type { PersonaCandidate } from "./quality_gate";
import { hash } from "../profile/workspace_files";

// Feedback only. Compare free prose from a known local candidate, never a legacy file or fixed skeleton.
export function proseTokens(candidate: PersonaCandidate) {
  const prose = [...candidate.origin, ...candidate.truths, ...Object.values(candidate.voice)].join(" ");
  const chars = Array.from(prose.normalize("NFKC").toLowerCase());
  return [...new Set(chars.slice(2).map((_, i) => hash(chars.slice(i, i + 3).join("")).slice(0, 12)))].sort();
}

export function similarity(candidate: PersonaCandidate, baseline?: string[]) {
  if (!baseline?.length) return undefined;
  const previous = new Set(baseline);
  const now = proseTokens(candidate);
  const intersection = now.filter((token) => previous.has(token)).length;
  return intersection / (previous.size + now.length - intersection);
}
