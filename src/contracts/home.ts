import { resolveCity, resolveHome } from "../geography";
import type { HomeLocation, PersonaContractV1, RelocationPatch } from "../types/persona_contract";

export const invalidHome = "Meta home_city must identify one verified city matching home_area, home_country and home_timezone. Use CC/area/city for ambiguous names.";
export const staleCity = "The saved home city is no longer verified. Restart with /persona init.";

export function sampleCity(sample: HomeLocation) {
  const city = resolveHome(sample);
  return sample.country_code && sample.country_code !== city?.country_code ? undefined : city;
}

// Drafts supply names. Only the resolver can bind an area and ID, and an
// existing interview lock must refer to that exact same catalog entry.
export function bindHome(identity: PersonaContractV1["identity"], locked?: HomeLocation): boolean {
  const city = resolveHome({ ...identity, home_area: identity.home_area ?? locked?.home_area });
  if (!city || (locked && sampleCity(locked)?.id !== city.id)) return false;
  identity.home_area = city.area;
  identity.home_city_id = city.id;
  if (identity.base_environment) identity.base_environment_city_id ??= city.id;
  return true;
}

export const invalidRelocation = "relocation.city must identify one verified city matching country and timezone. Use CC/area/city for ambiguous names.";

// Keep the v1 digest input unchanged. Derive all home fields together, including
// on replay of a receipt issued before the current catalog was installed.
export function relocationHome(patch: RelocationPatch) {
  const destination = resolveCity(patch);
  if (!destination) return;
  return {
    home_city: patch.city.split("/").at(-1)!.trim(),
    home_city_id: destination.id,
    home_area: destination.area,
    home_country: patch.country?.trim() || destination.country_code,
    home_timezone: destination.timezone,
  };
}
