// Offline synthetic inputs for the optional cross-package acceptance job.
// No real workspace or profile is read. Only data crosses the package boundary.
import { readFileSync, writeFileSync } from "node:fs";
import { toBlock } from "../../docs/protocols/interaction-preferences/v1/examples/portable.mjs";
import { buildValidDraftFiles } from "../../tests/helpers/persona-draft-fixture.mjs";
import { commitInput, withSample } from "../../tests/helpers/interview.mjs";

const destination = process.argv[2];
if (!destination) throw new Error("Pass a new JSON output path");
async function fourFiles() {
  const { fixture } = await import("../../tests/helpers/runtime-fixture.mjs");
  const { answers } = await import("../../tests/helpers/candidate.mjs");
  const cleanup = [];
  try {
    const { boot, file } = fixture({ after(fn) { cleanup.push(fn); } });
    const steps = [...answers.slice(0, -1), { action: "set_user_facts", name: "Lin" }];
    await boot().initialize({ steps });
    const paths = ["persona/PERSONA_PROFILE.md", "IDENTITY.md", "SOUL.md", "USER.md"];
    return { version: 3, files: Object.fromEntries(paths.map(name => [name, readFileSync(file(name), "utf8")])) };
  } finally {
    for (const fn of cleanup) fn();
  }
}

if (process.argv[3] && process.argv[3] !== "--v3") throw new Error("Unknown fixture format");
const slots = (keys, prefix = "") => Object.fromEntries(keys.map((key) => [key, "{{" + prefix + key + "}}"]));
const sample = {
  country_code: "CN",
  ...slots(["home_city", "home_country", "home_timezone", "home_area", "occupation",
    "environment", "aesthetic", "origin", "tension"]),
  hobbies: ["{{hobbies.0}}", "{{hobbies.1}}"],
  disposition: slots(["drive", "decision", "conflict", "tradeoff", "cadence", "humor"], "disposition."),
};
const files = buildValidDraftFiles({ closenessPreference: "proactive" });
const draft = commitInput(withSample(files, { sample }));
// The pre-sampling v2 interview accepted a fixed draft and returned no sample.
const legacyDraft = commitInput(files);
const menuDraft = (preferences) => {
  const next = structuredClone(draft);
  next.profile = next.profile.replace(/^- closeness_preference:.*$/m, "");
  next.projections.user = ["- Name:", "- What to call them:", "- Pronouns:", "- Timezone:",
    ...(Object.keys(preferences).length ? ["- Support reception mode:"] : []),
    ...Object.entries(preferences).map(([key, value]) => "  - " + key + ": " + value)].join("\n") + "\n";
  return next;
};
// Retained for downstream Her offline interaction-preference acceptance compatibility; do not alter exported schema.
const menus = [
  { answers: ["D"], draft: menuDraft({}) },
  { answers: ["B", "D"], draft: menuDraft({ first_need_when_distressed: "clarity_first" }) },
  { answers: ["A", "C"], draft: menuDraft({ first_need_when_distressed: "emotion_first", closeness_preference: "proactive" }) },
];
const partial = toBlock(JSON.stringify({ version: 1, closeness_preference: "reserved" }));
const exported = process.argv[3] === "--v3" ? await fourFiles() : { draft: menus[2].draft, legacyDraft, partial, menus };
writeFileSync(destination, JSON.stringify(exported), { flag: "wx", mode: 0o600 });
