import { randomInt } from "node:crypto";
import { sampleCity, staleCity } from "../contracts/home";
import type {
  InterviewSessionState, PersonaAgeBand, PersonaAnchors, PersonaSample, SampleHistoryEntry, StoredPersonaRecordV2,
} from "../types/persona_contract";
import { drawDisposition } from "./disposition";
import { drawCity } from "./cities";

type Option = [zh: string, en: string, affinity?: string, domain?: Domain];
type Domain = "craft" | "performance" | "analysis" | "observation";
type Activity = [zh: string, en: string, affinity: string, domain: Domain];

const work: Activity[] = [
  ["钟表维修", "watch repair", "IST", "craft"], ["木工", "woodworking", "SP", "craft"],
  ["服装制版", "pattern cutting", "SJ", "craft"], ["印刷校色", "print calibration", "IS", "observation"],
  ["园艺", "horticulture", "SF", "observation"], ["建筑测绘", "building surveys", "ST", "observation"],
  ["图书编目", "library cataloguing", "IJ", "analysis"], ["食品检测", "food testing", "TJ", "analysis"],
  ["物流调度", "dispatch planning", "ETJ", "analysis"], ["舞台灯光", "stage lighting", "EN", "performance"],
  ["录音剪辑", "audio editing", "INP", "performance"], ["活动主持", "event hosting", "EF", "performance"],
];
const school: Activity[] = [
  ["校刊", "school magazine", "NF", "observation"], ["校队", "school team", "ES", "performance"],
  ["校园广播", "school radio", "EF", "performance"], ["科学社", "science club", "NT", "analysis"],
  ["手工社", "craft club", "SP", "craft"], ["班级图书角", "class library", "IJ", "analysis"],
];
const environments: Option[] = [
  ["临街的窗", "street-facing window"], ["顶楼", "top floor"], ["带院子", "courtyard"],
  ["窄阳台", "narrow balcony"], ["斜屋顶", "sloping roof"], ["老街", "old quarter"],
  ["菜场旁", "near a market"], ["学校对面", "opposite a school"], ["小公园边", "beside a park"],
];
// Seven per domain leave at least one choice after six recent hobbies.
const hobbies: Activity[] = [
  ["篆刻", "seal carving", "I", "craft"], ["拼布", "quilting", "S", "craft"],
  ["纸模型", "paper models", "J", "craft"], ["旧物改造", "upcycling", "P", "craft"],
  ["陶艺", "pottery", "F", "craft"], ["手工装订", "bookbinding", "IS", "craft"],
  ["烘焙", "baking", "SJ", "craft"],
  ["魔术", "magic tricks", "EP", "performance"], ["合唱", "choir", "EF", "performance"],
  ["口琴", "harmonica", "I", "performance"], ["即兴剧", "improv", "NP", "performance"],
  ["打击乐", "percussion", "S", "performance"], ["配音", "voice acting", "N", "performance"],
  ["街舞", "street dance", "E", "performance"],
  ["围棋", "go puzzles", "IJ", "analysis"], ["数独", "sudoku", "T", "analysis"],
  ["定向越野", "orienteering", "EP", "analysis"], ["象棋", "chess", "J", "analysis"],
  ["策略桌游", "strategy games", "ET", "analysis"], ["机械谜盒", "puzzle boxes", "S", "analysis"],
  ["推理小说", "mystery novels", "N", "analysis"],
  ["观鸟", "birdwatching", "I", "observation"], ["天文观测", "stargazing", "N", "observation"],
  ["速写", "sketching", "P", "observation"], ["植物拓印", "botanical prints", "F", "observation"],
  ["街头摄影", "street photography", "E", "observation"], ["自然笔记", "nature journaling", "J", "observation"],
  ["采集环境音", "field recording", "S", "observation"],
];
const origins: Option[] = [
  ["一次搬家", "a move"], ["停电", "power cut"], ["第一次登台", "first performance"],
  ["修车铺", "repair shop"], ["旧相册", "old photo album"], ["失约", "missed appointment"],
  ["一场误会", "a misunderstanding"], ["旧车站", "old station"], ["落选", "rejection"],
  ["第一次独自", "first solo"], ["临时搭档", "temporary partner"], ["借来的", "borrowed"],
];
const aesthetics: Option[] = [
  ["粗陶", "stoneware"], ["几何纹", "geometric patterns"], ["旧铜", "aged brass"],
  ["靛蓝", "indigo"], ["磨砂玻璃", "frosted glass"], ["格纹", "checks"],
  ["原木", "untreated wood"], ["黑白线条", "monochrome lines"], ["亮橙", "bright orange"],
];

const WINDOW = 3;

export function resolveAgeBand(age?: number): PersonaAgeBand {
  if (age === undefined || !Number.isFinite(age)) return "early_career";
  if (age <= 22) return "campus";
  if (age <= 30) return "early_career";
  if (age <= 45) return "mid_career";
  return "senior";
}

function history(record?: StoredPersonaRecordV2): SampleHistoryEntry[] {
  if (record?.recent_samples?.length) return record.recent_samples.slice(0, WINDOW);
  const city = record?.contract.identity.home_city;
  return city ? [{ home_city: city }] : [];
}

export function drawSample(state: InterviewSessionState, record?: StoredPersonaRecordV2, diskCity?: string): PersonaSample {
  const recent = history(record);
  const cities = recent.map((entry) => entry.home_city);
  const currentCity = record?.contract.identity.home_city ?? diskCity;
  if (currentCity && !cities.includes(currentCity)) cities.unshift(currentCity);
  const language = state.interview_language;
  const index = language === "zh" ? 0 : 1;
  function choose<T extends Option>(field: Exclude<keyof PersonaAnchors, "disposition">, options: T[]): T {
    const used = new Set(recent.flatMap(({ anchors }) => anchors?.[field] ?? []));
    const available = options.filter(([zh, en]) => !used.has(zh) && !used.has(en));
    // One ticket per option plus one per matching trait. These are creative
    // preferences, not predictions about what a personality type can do.
    const weighted = available.flatMap((option) => {
      const matches = [...(option[2] ?? "")].filter((trait) => state.persona_mbti?.includes(trait));
      return Array<T>(1 + matches.length).fill(option);
    });
    return weighted[randomInt(weighted.length)];
  }
  const ageBand = resolveAgeBand(state.persona_age);
  const job = choose("occupation", ageBand === "campus" ? school : work);
  const related = choose("hobbies", hobbies.filter((item) => item[3] === job[3]));
  const independent = choose("hobbies", hobbies.filter((item) => item[3] !== job[3]));
  return {
    baseline: record?.revision ?? 0,
    ...(state.requested_city ?? drawCity(cities, language, undefined, state.user_facts?.timezone, state.city_pool)),
    age_band: ageBand,
    occupation: job[index],
    shared_skill: job[3],
    environment: choose("environment", environments)[index],
    hobbies: [related[index], independent[index]],
    origin: choose("origin", origins)[index],
    ...drawDisposition(state.persona_mbti ?? "", job[3], index, recent.flatMap((entry) => entry.anchors ?? [])),
    aesthetic: choose("aesthetic", aesthetics)[index],
  };
}

export function checkSampleBaseline(sample: PersonaSample | undefined, record?: StoredPersonaRecordV2) {
  if (sample && !sampleCity(sample)) return { ok: false, code: "stale_sample", reason: staleCity } as const;
  if (sample && sample.baseline !== (record?.revision ?? 0)) {
    return { ok: false, code: "stale_sample", reason: "The profile changed after sampling. Restart with /persona init." } as const;
  }
}

export function nextHistory(sample: PersonaSample, current?: StoredPersonaRecordV2): SampleHistoryEntry[] {
  const { baseline, shared_skill, age_band, occupation, environment, hobbies, origin, tension, aesthetic, disposition, ...home } = sample;
  const anchors = { occupation, environment, hobbies, origin, tension, aesthetic, ...(disposition && { disposition }) };
  return [{ ...home, anchors }, ...history(current)].slice(0, WINDOW);
}
