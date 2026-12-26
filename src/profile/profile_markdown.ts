// Stable profile API for consumers of the v2 plugin.
export { parseClosenessPreference } from "../contracts/support_reception";
export {
  parsePersonaProfileMarkdown,
  parseWorldRhythmConstraintsText,
  REQUIRED_PROFILE_SECTIONS,
  type ParsedPersonaProfile,
  type StructuredSection,
  type StructuredSectionValue,
  type SupportedProfileSection,
} from "./profile_parser";
export { buildPersonaContractFromProfile } from "./profile_contract";
export { renderPersonaProfileMarkdown } from "./profile_renderer";
