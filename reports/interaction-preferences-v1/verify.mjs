// Offline only. Export the original inputs or compare a new synthetic run to round 2.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const { lines, rounds } = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url), 'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
const answerHashes = [
  '1e989c67f8a0a4c4b7c0c06cb057f6995a77528839a3bbf858d91c6eb92a61d6',
  'b516b075ce756adbe9b8214f2cd2f189eb7725c9ddc46d2e599bca417ab82d43',
];
const intensity = 'emotional_intensity_tolerance';
const ends = {
  expressiveness: ['low', 'high'],
  pacing: ['slow', 'fast'],
  closeness_preference: ['reserved', 'proactive'],
  [intensity]: ['low', 'high'],
  first_need_when_distressed: ['emotion_first', 'clarity_first'],
};

function verdict(vote, row) {
  assert.ok([row.id, row.id + 1].includes(vote.first));
  assert.ok(['A', 'B', 'U'].includes(vote.pick));
  const low = vote.first === row.id ? 'A' : 'B';
  if (row.kind === intensity) return vote.calm.includes(low) ? '+' : '-';
  if (vote.pick === 'U') return 'U';
  return vote.pick === low ? '-' : '+';
}

function verify({ round, cases, sha256 }) {
  assert.equal(cases.length, 132);
  assert.equal(hash(JSON.stringify(cases.map(row => row.answer))), answerHashes[round - 1]);
  const scores = { persona: 0, both: 0, disagreements: 0 };
  const direct = {};
  const reviewers = { A: new Set(), B: new Set(), R: new Set() };
  const inputs = cases.map((row, i) => {
    const { id, lines: indices, answer, sha256: digest, judges, verdict: recorded, review, ...meta } = row;
    assert.equal(id, i);
    assert.ok(answer.trim());
    const prompt = indices.map(n => {
      assert.equal(typeof lines[n], 'string');
      return lines[n];
    }).join('\n');
    assert.equal(hash(prompt), digest);
    const kind = row.kind;
    if (!Object.hasOwn(ends, kind)) {
      assert.ok(review);
      direct[kind] = (direct[kind] || 0) + 1;
    } else if (row.side === ends[kind][0]) {
      const other = cases[i + 1];
      for (const field of ['mode', 'kind', 'index', 'input']) assert.equal(row[field], other[field]);
      assert.equal(other.side, ends[kind][1]);
      assert.equal(row.lines.length, other.lines.length);
      const changed = row.lines.flatMap((n, k) => n === other.lines[k] ? [] : [k]);
      assert.equal(changed.length, 1, 'Only the selected instruction may change within a pair');
      const rulesStart = row.lines.findIndex(n => lines[n].startsWith('- '));
      assert.ok(rulesStart >= 0);
      assert.equal(changed[0] - rulesStart, Object.keys(ends).indexOf(kind));
      assert.deepEqual(judges.map(j => j.judge), ['A', 'B', 'R']);
      for (const j of judges) reviewers[j.judge].add(j.id);
      const [a, b, r] = judges.map(j => verdict(j, row));
      if (a !== b) scores.disagreements++;
      const result = a === b ? a : r;
      assert.equal(result, recorded);
      scores[kind] = (scores[kind] || 0) + Number(result === '+');
      if (kind !== intensity && result === '+') scores[row.mode]++;
    }
    return { ...meta, prompt };
  });
  for (const ids of Object.values(reviewers)) assert.equal(ids.size, 50);
  assert.deepEqual(direct, { greeting: 12, task: 10, continue: 5, boundary: 5 });
  const exported = JSON.stringify(inputs);
  assert.equal(hash(exported), sha256);
  return { round, scores, direct, sha256, exported };
}

// Only the generated scene ID, occupation detail and neighborhood may vary.
// Do not mask the surrounding scene, user text, history or any guidance.
function normalizeScene(prompt) {
  return prompt
    .replace(/^(\[TIMELINE_ACTIVE_SCENE\] event_id=trans-)[a-f\d-]{36}(?= \| location=)/m, '$1<ID>')
    .replace(/^(persona_anchor: home_city=成都 \| occupation=平日负责)[^|\n]+?(?=，每周四整理上次的记录。 \| base_env=)/m, '$1<JOB>')
    .replace(/(\(truncated\) @ [^:\n]+?，四川省，)[^:\n]+(?=: )/g, '$1<AREA>')
    .replace(/( \| base_env=[^|\n]+?，四川省，)[^|\n]+(?= \| zones=)/g, '$1<AREA>');
}

function compare(file, reference) {
  const actual = JSON.parse(readFileSync(file, 'utf8'));
  const expected = JSON.parse(reference.exported);
  assert.equal(actual.length, expected.length);
  let frozen = 0;
  for (const [index, row] of actual.entries()) {
    const match = expected[index];
    if (match.mode === 'both' && match.prompt.includes('[TIMELINE_V3_GUIDANCE]') && row.prompt !== match.prompt) {
      assert.equal(normalizeScene(row.prompt), normalizeScene(match.prompt), 'Changed input at index ' + index);
      row.prompt = match.prompt;
      frozen++;
    }
    assert.deepEqual(row, match, 'Changed case at index ' + index);
  }
  assert.equal(hash(JSON.stringify(actual)), reference.sha256);
  console.log(JSON.stringify({ compared: actual.length, frozen, sha256: reference.sha256 }));
}

const option = process.argv[2];
const file = option?.startsWith('--compare=') && option.slice('--compare='.length);
assert.ok(file || [undefined, '--export=1', '--export=2'].includes(option));
assert.deepEqual(rounds.map(r => r.round), [1, 2]);
const verified = rounds.map(verify);
if (file) compare(file, verified[1]);
for (const { round, exported, ...summary } of verified) {
  if (!option) console.log(JSON.stringify({ round, ...summary }));
  else if (option === '--export=' + round) process.stdout.write(exported);
}
