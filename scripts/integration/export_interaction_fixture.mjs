// Offline synthetic inputs for the optional cross-package acceptance job.
// No real workspace or profile is read. Only data crosses the package boundary.
import { writeFileSync } from "node:fs";
import { toBlock } from "../../docs/protocols/interaction-preferences/v1/examples/portable.mjs";
import { buildValidDraftFiles } from "../../tests/helpers/persona-draft-fixture.mjs";
import { commitInput, withSample } from "../../tests/helpers/interview.mjs";

const destination = process.argv[2];
if (!destination) throw new Error("Pass a new JSON output path");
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
const partial = toBlock(JSON.stringify({ version: 1, closeness_preference: "reserved" }));
writeFileSync(destination, JSON.stringify({ draft, partial }), { flag: "wx", mode: 0o600 });
