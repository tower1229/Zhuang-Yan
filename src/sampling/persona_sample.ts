import { randomInt } from "node:crypto";
import { sampleCity, staleCity } from "../contracts/home";
import type {
  InterviewSessionState, PersonaAgeBand, PersonaAnchors, PersonaSample, SampleHistoryEntry, StoredPersonaRecordV2,
} from "../types/persona_contract";
import { drawDisposition } from "./disposition";
import { drawCity } from "./cities";
import { catalog, type Anchor } from "./catalog";

const WINDOW = 3;

export function resolveAgeBand(age: number): PersonaAgeBand {
  if (!Number.isInteger(age) || age < 16 || age > 99) throw new Error("Age must be 16–99");
  if (age <= 22) return "16-22";
  if (age <= 30) return "23-30";
  if (age <= 45) return "31-45";
  return "46-99";
}

function history(record?: StoredPersonaRecordV2): SampleHistoryEntry[] {
  if (record?.recent_samples?.length) return record.recent_samples.slice(0, WINDOW);
  const city = record?.contract.identity.home_city;
  return city ? [{ home_city: city }] : [];
}

export function eligible(pool: readonly Anchor[], recent: string[][]): readonly Anchor[] {
  if (!pool.length) throw new Error("Empty sampling pool");
  for (let depth = recent.length; depth > 0; depth--) {
    const used = new Set(recent.slice(0, depth).flat());
    const available = pool.filter(([id, zh, en]) => !used.has(id) && !used.has(zh) && !used.has(en));
    if (available.length) return available;
  }
  return pool;
}

export function drawSample(state: InterviewSessionState, record?: StoredPersonaRecordV2): PersonaSample {
  const recent = history(record);
  const language = state.interview_language;
  const index = language === "zh" ? 1 : 2;
  function choose(field: Exclude<keyof PersonaAnchors, "disposition" | "ids" | "tension">, pool: readonly Anchor[]) {
    const used = recent.map(({ anchors }) => {
      const item = anchors?.ids?.[field] ?? anchors?.[field];
      return item ? [item].flat() : [];
    });
    const allowed = eligible(pool, used);
    const weighted = allowed.flatMap((option) => {
      const matches = [...(option[3] ?? "")].filter((trait) => state.persona_mbti?.includes(trait));
      return Array<Anchor>(1 + matches.length).fill(option);
    });
    return weighted[randomInt(weighted.length)];
  }
  const band = resolveAgeBand(state.persona_age!);
  const job = choose("occupation", band === "16-22" ? [...catalog.school, ...catalog.work] : catalog.work);
  const skill = job[4]!;
  const related = choose("hobbies", catalog.hobbies.filter((item) => item[4] === skill));
  const other = choose("hobbies", catalog.hobbies.filter((item) => item[4] !== skill));
  const environment = choose("environment", catalog.environments);
  const origin = choose("origin", catalog.origins);
  const aesthetic = choose("aesthetic", catalog.aesthetics);
  const timezone = state.user_facts.timezone ?? undefined;
  const cities = recent.map((entry) => entry.home_city);
  const home = record?.contract.identity.home_city;
  if (home && !cities.includes(home)) cities.unshift(home);
  return {
    baseline: record?.revision ?? 0,
    ...(state.requested_city ?? drawCity(cities, language, undefined, timezone, state.city_pool)),
    ids: {
      occupation: state.occupation ? undefined : job[0], environment: environment[0], hobbies: [related[0], other[0]],
      origin: origin[0], aesthetic: aesthetic[0],
    },
    age_band: band, occupation: state.occupation ?? job[index], shared_skill: skill,
    environment: environment[index], hobbies: [related[index], other[index]], origin: origin[index],
    ...drawDisposition(state.persona_mbti ?? "", skill, index === 1 ? 0 : 1, recent.flatMap((entry) => entry.anchors ?? [])),
    aesthetic: aesthetic[index],
  };
}

export function checkSampleBaseline(sample: PersonaSample | undefined, record?: StoredPersonaRecordV2) {
  if (sample && !sampleCity(sample)) return { ok: false, code: "stale_sample", reason: staleCity } as const;
  if (sample && sample.baseline !== (record?.revision ?? 0)) {
    return { ok: false, code: "stale_sample", reason: "The profile changed after sampling. Restart with /persona init." } as const;
  }
}

export function nextHistory(sample: PersonaSample, current?: StoredPersonaRecordV2): SampleHistoryEntry[] {
  const { baseline, shared_skill, age_band, ids, occupation, environment, hobbies, origin, tension, aesthetic, disposition, ...home } = sample;
  const anchors = { ids, occupation, environment, hobbies, origin, tension, aesthetic, ...(disposition && { disposition }) };
  return [{ ...home, anchors }, ...history(current)].slice(0, WINDOW);
}
