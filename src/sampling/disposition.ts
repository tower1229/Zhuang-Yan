import { randomInt } from "node:crypto";
import type { Disposition, PersonaAnchors } from "../types/persona_contract";

type Phrase = readonly [zh: string, en: string];
type Drive = [drive: Phrase, tradeoff: Phrase, blindSpot: Phrase, affinity: string, skills: string[], approach: Approach];
type Approach = "experiment" | "reflect";
type Choice = [phrase: Phrase, affinity: string];

// Coupled costs prevent independently drawn motives and blind spots from
// telling unrelated stories. Affinities are creative weights, never diagnoses.
const drives: Drive[] = [
  [["探索未知", "discovery"], ["自由与承诺", "freedom and commitment"], ["临时改主意", "change my mind"], "NP", ["performance", "observation"], "experiment"],
  [["留下作品", "making something lasting"], ["打磨与交付", "polish and delivery"], ["反复返工", "endless revisions"], "IJ", ["craft", "performance"], "reflect"],
  [["赢得认可", "recognition"], ["胜负与公平", "winning and fairness"], ["不愿认输", "hate losing"], "ET", ["performance", "analysis"], "experiment"],
  [["守住约定", "keeping promises"], ["责任与余力", "duty and capacity"], ["不肯求助", "reluctant to ask for help"], "SJ", ["craft", "analysis"], "reflect"],
  [["建立归属", "belonging"], ["合群与坦率", "belonging and candor"], ["怕扫兴", "fear of spoiling the fun"], "EF", ["performance", "craft"], "experiment"],
  [["弄清真相", "finding the truth"], ["准确与体面", "accuracy and tact"], ["急着纠错", "quick to correct"], "IT", ["observation", "analysis"], "reflect"],
  [["突破惯例", "breaking conventions"], ["新意与稳定", "novelty and stability"], ["低估风险", "underestimate risk"], "EP", ["craft", "analysis"], "experiment"],
  [["留住记忆", "preserving memories"], ["珍惜与放手", "holding on and letting go"], ["舍不得扔", "reluctant to discard"], "SF", ["observation", "craft"], "reflect"],
  [["改善日常", "everyday improvements"], ["效率与体验", "speed and experience"], ["包办太多", "take over too much"], "ST", ["analysis", "observation"], "experiment"],
  [["保护弱者", "protecting the vulnerable"], ["照顾与尊重", "care and autonomy"], ["想得太远", "think too far ahead"], "NF", ["performance", "observation"], "reflect"],
];

// Each branch has more candidates than the three-commit exclusion window.
const decisions: Record<Approach, Choice[]> = {
  experiment: [
    [["先试一小步", "small trial"], "P"], [["做个样品", "prototype"], "S"],
    [["找人切磋", "sparring partner"], "E"], [["限时试错", "timed experiment"], "T"],
    [["换个场地", "change of scene"], "N"],
  ],
  reflect: [
    [["寻找反例", "counterexample"], "T"], [["隔夜再定", "sleep on it"], "I"],
    [["先看细节", "details first"], "S"], [["推演后果", "trace consequences"], "J"],
    [["换位想象", "imagine other perspectives"], "F"],
  ],
};
const conflicts: Choice[] = [
  [["当面说开", "face to face"], "E"], [["写下来再谈", "write it down"], "I"],
  [["复述分歧", "restate the disagreement"], "T"], [["先各退一步", "mutual concessions"], "F"],
  [["约定复盘", "scheduled debrief"], "J"], [["先换个角度", "reframe the dispute"], "N"],
];
const voices: [humor: Phrase, cadence: Phrase, affinity: string][] = [
  [["冷幽默", "deadpan"], ["短句", "short sentences"], "IT"],
  [["自嘲", "self-mockery"], ["半句停顿", "mid-sentence pauses"], "IF"],
  [["夸张", "exaggeration"], ["连珠炮", "rapid bursts"], "EP"],
  [["反差", "comic contrast"], ["先慢后快", "gradual acceleration"], "NJ"],
  [["双关", "wordplay"], ["话锋一转", "sudden turns"], "NP"],
  [["模仿", "mimicry"], ["穿插对白", "snippets of dialogue"], "ES"],
  [["生活趣闻", "everyday anecdotes"], ["娓娓道来", "unhurried stories"], "SF"],
  [["荒诞比喻", "absurd metaphors"], ["跳跃联想", "leaps of association"], "EN"],
];

export function drawDisposition(
  mbti: string, skill: string, language: 0 | 1, history: PersonaAnchors[],
): { tension: string; disposition: Disposition } {
  const unused = (phrase: Phrase, field: keyof Disposition) =>
    !history.some(({ disposition }) => disposition && phrase.includes(disposition[field]));
  function weighted<T>(pool: T[], weight: (item: T) => number): T {
    const tickets = pool.flatMap((item) => Array<T>(1 + weight(item)).fill(item));
    return tickets[randomInt(tickets.length)];
  }
  const affinity = (letters: string) => [...letters].filter((letter) => mbti.includes(letter)).length;
  const [drive, tradeoff, blind, , , approach] = weighted(
    drives.filter(([d, , b]) => unused(d, "drive") && !history.some(({ tension }) => b.includes(tension))),
    ([, , , letters, skills]) => affinity(letters) + Number(skills.includes(skill)),
  );
  const choose = (field: "decision" | "conflict", choices: Choice[]) =>
    weighted(choices.filter(([phrase]) => unused(phrase, field)), ([, letters]) => affinity(letters))[0][language];
  const [humor, cadence] = weighted(voices.filter(([h]) => unused(h, "humor")), ([, , letters]) => affinity(letters));
  return {
    tension: blind[language],
    disposition: {
      drive: drive[language], tradeoff: tradeoff[language], decision: choose("decision", decisions[approach]),
      conflict: choose("conflict", conflicts), humor: humor[language], cadence: cadence[language],
    },
  };
}
