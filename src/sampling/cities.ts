import { randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolvePluginRootDir } from "../interview/mbti_lookup";
import type { HomeLocation } from "../types/persona_contract";

type Region = [country: string, area: string, zone: string, cities: string[]];
let catalog: Region[] | undefined;

function regions(): Region[] {
  if (!catalog) {
    catalog = JSON.parse(fs.readFileSync(path.join(resolvePluginRootDir(), "assets", "cities.json"), "utf8")) as Region[];
  }
  return catalog;
}

function cityKey(name: string) {
  return name.trim().normalize("NFKC").toLowerCase().replace(/(?<=..)市$/u, "");
}

function location(
  [country, area, zone]: Region, city: string, language: string, source: HomeLocation["city_source"],
): HomeLocation {
  return {
    country_code: country, home_area: area, city_source: source,
    home_city: city,
    home_country: new Intl.DisplayNames([language], { type: "region" }).of(country) ?? country,
    home_timezone: zone,
  };
}

// Only the human-facing command may override a draw. Require a unique catalog match.
export function lookupCity(value: string, language: string): HomeLocation | undefined {
  const [, code, area, name] = /^(?:([A-Z]{2})\/(?:([^/]+)\/)?)?([^/]+)$/i.exec(value) ?? [];
  if (!name) return;
  const key = cityKey(name);
  let match: HomeLocation | undefined;
  for (const row of regions()) {
    const [country, subdivision, , cities] = row;
    if (area && area.toUpperCase() !== subdivision.toUpperCase()) continue;
    if (code && code.toUpperCase() !== country) continue;
    for (const city of cities) {
      if (cityKey(city) !== key) continue;
      if (match) return;
      match = location(row, city, language, "explicit");
    }
  }
  return match;
}

export function hasRegion(code: string) {
  return regions().some(([country]) => country === code);
}

function cityPool(host: Intl.ResolvedDateTimeFormatOptions, timezone?: string, requested?: string):
  [Region[], HomeLocation["city_source"]] {
  const all = regions();
  if (requested === "global") return [all, "global"];
  if (requested) return [all.filter(([code]) => code === requested), "region"];
  const country = new Intl.Locale(host.locale).region;
  const userZone = timezone?.trim().split(/[\s(]/)[0];
  for (const zone of [userZone, host.timeZone]) {
    if (!zone) continue;
    const matching = all.filter((row) => row[2] === zone);
    if (!matching.length) continue;
    const local = matching.filter(([code]) => code === country);
    return [local.length ? local : matching, zone === userZone ? "user_timezone" : "host_timezone"];
  }
  const local = all.filter(([code]) => code === country);
  return local.length ? [local, "locale"] : [all, "global"];
}

export function drawCity(
  recent: string[],
  language: string,
  host = Intl.DateTimeFormat().resolvedOptions(),
  timezone?: string,
  requested?: string,
): HomeLocation {
  const [pool, source] = cityPool(host, timezone, requested);

  // Exclude names before sampling regions. Only relax the oldest exclusion if
  // every locality in the entire pool is exhausted (e.g. a small territory).
  const excluded = recent.map(cityKey);
  const areas = new Map<string, Region[]>();
  while (!areas.size) {
    for (const [code, area, zone, cities] of pool) {
      const names = cities.filter((city) => !excluded.includes(cityKey(city)));
      if (!names.length) continue;
      const key = code + "/" + area;
      const group = areas.get(key) ?? [];
      group.push([code, area, zone, names]);
      areas.set(key, group);
    }
    if (!areas.size && !excluded.pop()) throw new Error("Empty city catalog");
  }
  const area = [...areas.values()][randomInt(areas.size)];
  // Subdivisions can span time zones. Give each locality one ticket.
  const choices = area.flatMap((row) => row[3].map((city) => ({ row, city })));
  const { row, city } = choices[randomInt(choices.length)];
  return location(row, city, language, source);
}
