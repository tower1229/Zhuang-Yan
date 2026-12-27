// Report matches in the submitted text only. Do not send previous drafts
// to the model. Adjacent matching windows belong to one repair.
function tokens(text: string, han: boolean): string[] {
  return han ? text.match(/\p{Script=Han}/gu) ?? [] : text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
}

function windows(text: string, size: number, han: boolean) {
  const words = tokens(text, han);
  const result: string[] = [];
  for (let i = 0; i + size <= words.length; i++) result.push(words.slice(i, i + size).join(han ? "" : " "));
  return result;
}

export function copiesNotes(prose: string, notes: string) {
  return [true, false].some((han) => {
    const size = han ? 8 : 6;
    const known = new Set(windows(notes, size, han));
    return windows(prose, size, han).some((part) => known.has(part));
  });
}

function trigramJaccard(a: string, b: string): number {
  const trigrams = (s: string) => {
    const clean = s.replace(/\s+/g, "");
    const set = new Set<string>();
    for (let i = 0; i <= clean.length - 3; i += 1) {
      set.add(clean.slice(i, i + 3));
    }
    return set;
  };
  const sa = trigrams(a);
  const sb = trigrams(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let intersection = 0;
  for (const item of sa) {
    if (sb.has(item)) intersection += 1;
  }
  const union = sa.size + sb.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function sections(raw: string) {
  const result: { name: string; text: string }[] = [];
  let name = "Origin";
  for (const [index, text] of raw.replace(/<!--[\s\S]*?-->/g, "").split(/^##[ \t]+(.+?)\s*$/gm).entries()) {
    if (index % 2) name = text;
    else result.push({
      name,
      text: text.replace(/^#.*$|^- [a-zA-Z0-9_ ]+:/gm, "")
        .replace(/\b(?:USER|SOUL|MEMORY|IDENTITY|(?:persona[\\/])?PERSONA_PROFILE)\.md\b/gi, "")
        .trim(),
    });
  }
  return result;
}

// Structural warning catches a familiar support script even after synonyms
// change. It is not a rejection: two users can genuinely need similar support.
function supportSequence(raw: string) {
  const core = sections(raw).find(({ name }) => name === "Core Truths");
  const themes = [
    /冷[淡感]|疏离|克制|冷静|reserved|aloof/i,
    /烦躁|压力|卡[住壳]|困扰|stress|stuck/i,
    /共鸣|兴头|兴致|热度|excitement|enthusiasm/i,
    /分歧|敷衍|判断|disagree|judgment/i,
  ];
  return (core?.text.split(/\n/).map((line) => themes.findIndex((pattern) => pattern.test(line)))
    .filter((theme) => theme >= 0) ?? []).slice(0, 4);
}

export function auditProse(file: string, next: string, previous: string, errors: string[], warnings: string[]) {
  const old = sections(previous);
  const current = sections(next);
  for (const han of [true, false]) {
    const size = han ? 12 : 8;
    const known = new Set(old.flatMap(({ text }) => windows(text, size, han)));
    for (const { name, text } of current) {
      const hits = new Set<string>();
      let matching = false;
      for (const part of windows(text, size, han)) {
        const found = known.has(part);
        if (found && !matching) hits.add(part);
        matching = found;
      }
      if (hits.size) {
        const threshold = han ? ">=12 consecutive CJK characters" : ">=8 consecutive English words";
        errors.push(file + " failed freshness audit: " + name + " " + threshold + " reused: " + [...hits].join(" | "));
      }
    }
  }
  const sim = trigramJaccard(current.map((s) => s.text).join(" "), old.map((s) => s.text).join(" "));
  if (sim > 0.65) errors.push(file + " failed freshness audit: prose similarity too high (" + sim.toFixed(2) + " > 0.65)");
  if (file === "SOUL.md") {
    const before = supportSequence(previous);
    const after = supportSequence(next);
    if (new Set(after.slice(0, 3)).size === 3 && after.slice(0, 3).every((value, i) => value === before[i])) {
      warnings.push("SOUL.md Core Truths repeats the previous support sequence. Lead with independent choices and move support tactics to MEMORY.md.");
    }
  }
}
