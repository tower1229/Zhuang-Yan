import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { buildValidDraftFiles } from "./helpers/persona-draft-fixture.mjs";

const require = createRequire(import.meta.url);
const { catalogCities, resolveCity, resolveHome, repeatsCity } = require("../dist/src/geography.js");
const { validateProfile } = require("../dist/src/quality/profile_validation.js");
const { checkSampleBaseline } = require("../dist/src/sampling/persona_sample.js");
const { draftingBrief } = require("../dist/src/interview/drafting.js");
const { tryApplyPersonaPatch } = require("../dist/src/contracts/apply_patch.js");
const { validatePersonaPatchV1, computePatchDigest } = require("../dist/src/contracts/patch_validator.js");
const { renderPersonaProfileMarkdown } = require("../dist/src/profile/profile_markdown.js");
const profile = buildValidDraftFiles({ city: "杭州" })["persona/PERSONA_PROFILE.md"];

test("every drawable city resolves in both interview languages, with unique IDs and valid zones", () => {
  const cities = catalogCities();
  assert.equal(cities.length, 8670);
  assert.equal(new Set(cities.map(c => c.id)).size, cities.length);
  const locales = ["en", "zh"].map(lang => new Intl.DisplayNames(lang, { type: "region" }));
  const zones = new Set();
  for (const city of cities) {
    assert.equal(resolveCity({ city: city.selector }), city);
    for (const locale of locales) {
      assert.equal(resolveCity({ city: city.city, country: locale.of(city.country_code),
        area: city.area, timezone: city.timezone }), city);
    }
    assert.equal(city.latitude === undefined, city.longitude === undefined);
    if (city.latitude !== undefined) {
      assert.ok(Math.abs(city.latitude) <= 90 && Math.abs(city.longitude) <= 180);
    }
    zones.add(city.timezone);
  }
  for (const timeZone of zones) new Intl.DateTimeFormat("en", { timeZone });
  assert.equal(resolveCity({ city: "CN/杭州" }).id, "CN-330100");
  assert.equal(resolveCity({ city: "上海市" }).id, resolveCity({ city: "Shanghai" }).id);
  assert.equal(resolveCity({ city: "US/Hastings", timezone: "America/Chicago" }), undefined);
  assert.equal(resolveCity({ city: "Paris" }), undefined);
  assert.equal(resolveCity({ city: "London", country: "GB" }).timezone, "Europe/London");
  assert.equal(resolveCity({ city: "ZA/11/Atlantis" }).id, "GN-3370352");
  assert.equal(repeatsCity("Photo indoors", "GH/08/Ho"), false);
  assert.equal(repeatsCity("Photo in HO", "GH/08/Ho"), true);
  assert.equal(repeatsCity("路过虚构城大桥", "虚构城"), true);
  for (const city of ["CN/Atlantis", "虚构之城", "浙江省", "西湖区", "杭\u200b州", "CN/广东省/杭州", "CN/杭州/"]) {
    assert.equal(resolveCity({ city }), undefined);
  }
});

test("recheck legacy drafts, supplied IDs, locked areas and stale interviews before accepting a home", () => {
  for (const mode of ["draft", "legacy"]) {
    const checked = validateProfile(profile, mode);
    assert.deepEqual(checked.errors, []);
    assert.equal(checked.contract.identity.home_city_id, "CN-330100");
    assert.equal(checked.contract.identity.home_area, "浙江省");
    for (const bad of [
      profile.replace("home_city: 杭州", "home_city: 云海幻城"),
      profile.replace("Asia/Shanghai", "Asia/Tokyo"),
      profile.replace("home_country: 中国", "home_country: US"),
      profile.replace("## Meta", "## Meta\n- home_city_id: GN-1850147"),
    ]) assert.match(validateProfile(bad, mode).errors.join(), /verified city/);
  }
  assert.match(validateProfile(profile, "draft", { home_city: "杭州", home_area: "广东省" }).errors.join(), /verified city/);
  assert.equal(checkSampleBaseline({ home_city: "桃花源", baseline: 0 }).code, "stale_sample");
  assert.match(draftingBrief({ sample: { home_city: "虚构城" } }).wait, /no longer verified/);
});

test("relocations preserve the wire digest and atomically replace home details, including on replay", () => {
  const { contract } = validateProfile(profile, "draft");
  for (const bad of [
    { city: "CN/Atlantis" }, { city: "US/Springfield" }, { city: "京都", country: "CN" },
    { city: "杭州", timezone: "Asia/Tokyo" },
  ]) {
    const patch = { type: "relocation", ...bad };
    assert.equal(validatePersonaPatchV1(patch).ok, false);
    assert.equal(tryApplyPersonaPatch(contract, patch).ok, false);
  }
  for (const city of ["US/NE/Hastings", "京都", "Hangzhou"]) {
    const patch = { type: "relocation", city };
    const checked = validatePersonaPatchV1(patch);
    assert.equal(checked.digest, computePatchDigest(patch));
    const next = tryApplyPersonaPatch(contract, patch);
    const target = resolveCity(patch);
    assert.equal(resolveHome(next.contract.identity), target);
    assert.equal(next.contract.identity.home_country, target.country_code);
    assert.equal(next.contract.identity.home_timezone, target.timezone);
    assert.equal(next.contract.identity.base_environment_city_id, "CN-330100");
    const updated = tryApplyPersonaPatch(next.contract, { type: "living_environment_change", base_environment: "新居" });
    assert.equal(updated.contract.identity.base_environment_city_id, target.id);
    const exported = validateProfile(renderPersonaProfileMarkdown(next.contract), "legacy");
    assert.deepEqual(exported.errors, []);
    assert.equal(resolveHome(exported.contract.identity), target);
  }
  assert.equal(contract.identity.home_city, "杭州");
});
