import { randomInt } from "node:crypto";
import { catalogCities, resolveCity, type City } from "../geography";
import type { HomeLocation } from "../types/persona_contract";

function cityKey(name: string) {
  return name.trim().normalize("NFKC").toLowerCase().replace(/(?<=..)市$/u, "");
}

function location(
  { country_code, area, timezone, city }: City, language: string, source: HomeLocation["city_source"],
): HomeLocation {
  return {
    country_code, home_area: area, city_source: source,
    home_city: city,
    home_country: new Intl.DisplayNames([language], { type: "region" }).of(country_code) ?? country_code,
    home_timezone: timezone,
  };
}

export function lookupCity(value: string, language: string): HomeLocation | undefined {
  const city = resolveCity({ city: value });
  return city && location(city, language, "explicit");
}

export function hasRegion(code: string) {
  return catalogCities().some(city => city.country_code === code);
}

function cityPool(host: Intl.ResolvedDateTimeFormatOptions, timezone?: string, requested?: string):
  [readonly City[], HomeLocation["city_source"]] {
  const all = catalogCities();
  if (requested === "global") return [all, "global"];
  if (requested) return [all.filter((city) => city.country_code === requested), "region"];
  const country = new Intl.Locale(host.locale).region;
  const userZone = timezone?.trim().split(/[\s(]/)[0];
  for (const zone of [userZone, host.timeZone]) {
    if (!zone) continue;
    const matching = all.filter((row) => row.timezone === zone);
    if (!matching.length) continue;
    const local = matching.filter((city) => city.country_code === country);
    return [local.length ? local : matching, zone === userZone ? "user_timezone" : "host_timezone"];
  }
  const local = all.filter((city) => city.country_code === country);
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
  const excluded = recent.map(name => cityKey(resolveCity({ city: name })?.city ?? name));
  const areas = new Map<string, City[]>();
  while (!areas.size) {
    for (const city of pool) {
      if (excluded.includes(cityKey(city.city))) continue;
      const key = city.country_code + "/" + city.area;
      const group = areas.get(key) ?? [];
      group.push(city);
      areas.set(key, group);
    }
    if (!areas.size && !excluded.pop()) throw new Error("Empty city catalog");
  }
  const choices = [...areas.values()][randomInt(areas.size)];
  return location(choices[randomInt(choices.length)], language, source);
}
