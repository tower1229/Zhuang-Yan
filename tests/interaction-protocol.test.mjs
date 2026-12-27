import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { fromBlock, readJson, toBlock } from "../docs/protocols/interaction-preferences/v1/examples/portable.mjs";

const root = new URL("../docs/protocols/interaction-preferences/v1/", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const schema = JSON.parse(read("schema.json"));
const validate = new Ajv2020().compile(schema);
const cases = JSON.parse(read("conformance/cases.json"));

test("v1 schema accepts partial documents, rejects invalid versions and invalid known fields", () => {
  assert.equal(validate({ version: 1 }), false);
  assert.equal(validate({ version: 1, unknown: true }), false);
  assert.equal(validate({ version: "1", pacing: "fast" }), false);
  for (const [key, field] of Object.entries(schema.properties)) {
    if (key === "version") continue;
    for (const value of field.enum) {
      assert.ok(validate({ version: 1, [key]: value, unknown: true }));
      assert.equal(validate({ version: 2, [key]: value }), false);
      assert.equal(validate({ version: 1, [key]: [value] }), false);
    }
  }
});

test("independent reader and writer interoperate using the published examples alone", () => {
  for (const name of ["complete", "minimal", "partial"]) {
    const json = JSON.parse(read("examples/" + name + ".json"));
    assert.ok(validate(json));
    const markdown = read("examples/" + name + ".md");
    assert.equal(toBlock(JSON.stringify(json)), markdown.replace(/\r\n/g, "\n"));
    assert.deepEqual(fromBlock(markdown), json);
    const [header, ...lines] = markdown.trimEnd().split(/\r?\n/);
    assert.deepEqual(fromBlock([header, ...lines.reverse()].join("\r\n")), json);
    assert.equal(lines.length, { complete: 5, minimal: 1, partial: 2 }[name]);
  }
});

test("standalone block reader refuses duplicate fields, invalid scalars and surrounding prose", () => {
  const block = read("examples/minimal.md").trimEnd();
  for (const input of [block + "\n  - closeness_preference: proactive", block + " # note",
    block + "\n  - __proto__: high", block + "\n- Notes: private", "prefix\n" + block, "- Support reception mode:"]) {
    assert.throws(() => fromBlock(input), /canonical block|Invalid or duplicate/);
  }
});

test("offline vectors cover C01–C08 and match the strict producer schema after duplicate detection", () => {
  const ids = new Set(cases.map(({ id }) => id));
  assert.equal(ids.size, cases.length);
  assert.deepEqual([...new Set(cases.map(({ id }) => id.split(".")[0]))],
    ["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08"]);
  for (const { id, format, input, expected, writeValid } of cases) {
    if (Object.keys(expected).length) assert.ok(validate({ version: 1, ...expected }), id);
    if (format !== "json") continue;
    assert.deepEqual(readJson(input), { preferences: expected, writable: writeValid }, id);
    if (writeValid) assert.ok(validate(JSON.parse(input)), id);
    else assert.throws(() => toBlock(input), /Invalid preference document/, id);
  }
});

test("standalone consumer checks escaped names without mixing in nested extensions", () => {
  const ok = '{"version":1,"pacing":"fast","ext":[{"pacing":"slow","text":"{\\"pacing\\":1}"}]}';
  assert.deepEqual(readJson(ok), { preferences: { pacing: "fast" }, writable: true });
  assert.deepEqual(readJson('{"version":1,"pacing":"slow","p\\u0061cing":"fast","expressiveness":"high"}'),
    { preferences: { expressiveness: "high" }, writable: false });
  assert.deepEqual(readJson('{"version":1,"pacing":"fast","ext":{"k":1,"k":2}}'),
    { preferences: { pacing: "fast" }, writable: false });
  assert.deepEqual(readJson("{"), { preferences: {}, writable: false });
});
