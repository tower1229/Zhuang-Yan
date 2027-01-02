import type { SupportReceptionMode } from "../contracts/support_reception";
import {
  PERSONA_CONTRACT_SCHEMA_VERSION,
  type ALLOWED_PATCH_TYPES,
  type RHYTHM_ACTIVITY_KEYS,
} from "../plugin_metadata";

export type PersonaPatchType = (typeof ALLOWED_PATCH_TYPES)[number];
export type RhythmActivityKey = (typeof RHYTHM_ACTIVITY_KEYS)[number];

export type { SupportReceptionMode };
export type ExpressivenessLevel = SupportReceptionMode["expressiveness"];
export type PacingLevel = SupportReceptionMode["pacing"];
export type ClosenessPreference = SupportReceptionMode["closeness_preference"];
export type EmotionalIntensityTolerance = SupportReceptionMode["emotional_intensity_tolerance"];
export type FirstNeedWhenDistressed = SupportReceptionMode["first_need_when_distressed"];

export interface RhythmWindowRange {
  start: string;
  end: string;
}

export type WorldRhythmConstraintValue =
  | RhythmWindowRange
  | { ranges: RhythmWindowRange[] };

export type WorldRhythmConstraints = Partial<
  Record<RhythmActivityKey, WorldRhythmConstraintValue>
>;

export interface PersonaRichMetadata {
  persona_id?: string;
  primary_language?: string;
  display_name?: string;
  age?: string;
  gender?: string;
  mbti?: string;
  life_stage?: string;
  mobility_radius?: string;
  aesthetic_bias?: string;
  appearance_priority?: string;
}

export interface PersonaContractV1 {
  schema_version: typeof PERSONA_CONTRACT_SCHEMA_VERSION;
  identity: {
    home_city?: string;
    home_city_id?: string;
    home_area?: string;
    home_country?: string;
    home_timezone?: string;
    living_style?: string;
    occupation_style?: string;
    base_environment?: string;
    base_environment_city_id?: string;
    common_zones: string[];
    routine_context: string[];
  };
  soul: {
    temperament?: string;
    emotional_style?: string;
    social_style?: string;
    cognitive_style?: string;
    aesthetic_bias?: string;
    closeness_preference?: ClosenessPreference;
    values: string[];
  };
  memory: {
    long_term_habits: string[];
    long_term_preferences: string[];
    durable_commitments: string[];
    recurring_patterns: string[];
    important_non_temporal_facts: string[];
  };
  rhythm: {
    weekday_bias: string[];
    weekend_bias: string[];
    morning_bias: string[];
    afternoon_bias: string[];
    evening_bias: string[];
    late_night_bias: string[];
  };
  appearance: {
    default_home_style?: string;
    default_outing_style?: string;
    default_exercise_style?: string;
    appearance_priority?: string;
    change_triggers: string[];
    non_triggers: string[];
    style_constraints: string[];
  };
  scene: {
    plausible_locations: string[];
    plausible_activities: string[];
    rare_but_possible_scenes: string[];
    implausible_or_rare_locations: string[];
    implausible_or_rare_activities: string[];
  };
  constraints: {
    must: string[];
    should: string[];
    avoid: string[];
  };
  world_rhythm_constraints?: WorldRhythmConstraints;
  rich?: PersonaRichMetadata;
}

export type RhythmWindowPatchValue =
  | RhythmWindowRange
  | RhythmWindowRange[]
  | { ranges: RhythmWindowRange[] };

export type PersonaPatchV1 =
  | {
      type: "relocation";
      city: string;
      country?: string;
      timezone?: string;
    }
  | {
      type: "career_change";
      occupation_style: string;
    }
  | {
      type: "durable_rhythm_change";
      windows: Partial<Record<RhythmActivityKey, RhythmWindowPatchValue>>;
    }
  | {
      type: "appearance_style_shift";
      default_home_style?: string;
      default_outing_style?: string;
      default_exercise_style?: string;
      aesthetic_bias?: string;
      style_constraints_add?: string[];
      style_constraints_remove?: string[];
    }
  | {
      type: "living_environment_change";
      base_environment?: string;
      common_zones_add?: string[];
      common_zones_remove?: string[];
      plausible_locations_add?: string[];
    }
  | {
      type: "durable_habit_change";
      long_term_habits_add?: string[];
      long_term_habits_remove?: string[];
      durable_commitments_add?: string[];
      important_non_temporal_facts_add?: string[];
      plausible_activities_add?: string[];
    };

export interface EvolutionRecord {
  domain: PersonaPatchType;
  transition_event_id: string;
  patch_digest: string;
  patch: PersonaPatchV1;
  applied_at: string;
  revision: number;
}

export interface CommittedEventRecord {
  transition_event_id: string;
  patch_digest: string;
  domain: PersonaPatchType;
  revision: number;
  committed_at: string;
}

export interface DraftSnapshot {
  profile_text: string;
  soul_text: string;
  memory_text: string;
  prose?: string[];
}

// Order is part of the v2 draft digest and recovery plan.
export const LEGACY_TARGETS = [
  "persona/PERSONA_PROFILE.md",
  "SOUL.md",
  "MEMORY.md",
  "USER.md",
  "IDENTITY.md",
] as const;

export type WorkspaceTarget = (typeof LEGACY_TARGETS)[number];
export const WORKSPACE_TARGET_PATHS = LEGACY_TARGETS.filter((name) => name !== "MEMORY.md");
export type ActiveTarget = (typeof WORKSPACE_TARGET_PATHS)[number];
export type PersonaWorkspaceDraftFiles = Record<WorkspaceTarget, string>;
export type RelocationPatch = Extract<PersonaPatchV1, { type: "relocation" }>;

export interface PendingInitialization {
  mode: "init" | "rebuild";
  interview: { session_key: string; id: string };
  draft_digest: string;
  remaining: WorkspaceTarget[];
  previous_digests: Partial<Record<WorkspaceTarget, string>>;
  identity_text: string;
  user_text: string;
}

export interface ProjectionRecoveryState {
  plan?: import("../profile/workspace_draft").ProjectionPlan;
  baseline?: Partial<Record<WorkspaceTarget, string>>;
  retained_soul?: { approved: string; actual: string };
  last_receipt?: {
    id: string;
    request?: string;
    revision: number;
    kind: string;
    supersedes?: string;
    retained?: string[];
  };
  pending_profile?: boolean;
  pending_location?: RelocationPatch;
  profile_synced_revision: number;
  identity_synced_revision: number;
  identity_fields?: Record<string, string>;
  last_projection_error?: string;
  last_synced_at?: string;
}

export interface StoredPersonaRecordV2 {
  version: 2;
  workspace_key: string;
  workspace_dir: string;
  agent_id: string;
  managed: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
  contract: PersonaContractV1;
  last_evolutions: Partial<Record<PersonaPatchType, EvolutionRecord>>;
  committed_events: Record<string, CommittedEventRecord>;
  projection_recovery: ProjectionRecoveryState;
  recent_samples?: SampleHistoryEntry[];
  snapshot_key?: string;
  pending_initialization?: PendingInitialization;
}

export interface PersonaCapabilities {
  protocol_version: "3";
  patch_version: "1";
  allowed_change_types: readonly PersonaPatchType[];
  rhythm_activity_keys: readonly RhythmActivityKey[];
  transport: "agent_tool";
  transports: readonly ["agent_tool"];
  status_transport: "gateway_rpc";
}

export interface MbtiLookupResult {
  human_mbti: string;
  recommended: string;
  reason: string;
  social_friction_signature?: string;
  core_social_need?: string;
  ideal_counterparty_presence?: string;
  pair_core_value?: string;
  desired_emotional_impact?: string;
  base_counterparty_profile?: Record<string, unknown>;
}

export type InterviewStep = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface HomeLocation {
  home_area?: string;
  country_code?: string;
  city_source?: "explicit" | "region" | "user_timezone" | "host_timezone" | "locale" | "global";
  home_city: string;
  home_country: string;
  home_timezone: string;
}

export interface Disposition {
  drive: string;
  tradeoff: string;
  decision: string;
  conflict: string;
  humor: string;
  cadence: string;
}

export interface AnchorIds {
  occupation?: string;
  environment?: string;
  hobbies?: string[];
  origin?: string;
  aesthetic?: string;
}

export interface PersonaAnchors {
  ids?: AnchorIds;
  // Missing on samples locked before disposition sampling shipped.
  disposition?: Disposition;
  occupation: string;
  environment: string;
  hobbies: string[];
  origin: string;
  tension: string;
  aesthetic: string;
}

export interface SampleHistoryEntry extends Partial<HomeLocation> {
  home_city: string;
  anchors?: PersonaAnchors;
}

export type PersonaAgeBand = "16-22" | "23-30" | "31-45" | "46-99";

export interface PersonaSample extends HomeLocation, PersonaAnchors {
  baseline: number;
  shared_skill: string;
  age_band?: PersonaAgeBand;
}

export interface DraftPresentation { run: string; digest: string; at: number }

export interface InterviewSessionState {
  version: 3;
  interview_id: string;
  answers_revision: number;
  expires: number;
  workspace_key: string;
  scope: string;
  mode: "init" | "rebuild";
  step: InterviewStep;
  existing_targets: string[];
  interview_language: "zh" | "en";
  human_mbti?: string;
  persona_gender?: "Male" | "Female";
  persona_mbti?: string;
  partnerChosen?: boolean;
  persona_name?: string;
  persona_age?: number;
  rejected_names?: string[];
  requested_city?: HomeLocation;
  city_pool?: string;
  occupation?: string;
  character_details?: string;
  sample?: PersonaSample;
  user_facts: import("../profile/user_file").UserFields;
  reused: import("../profile/user_file").UserFields;
  note?: string;
  duplicateNote?: boolean;
  compatibilitySkip?: boolean;
  factsReviewed?: boolean;
  pendingAnswers?: Record<string, unknown>;
  rebuildSnapshot?: string;
  keepSoul?: string;
  replacements?: Partial<Record<ActiveTarget, string>>;
  presented?: DraftPresentation & { first?: DraftPresentation };
  lastAnswer?: { run: string; digest: string };
  synthesis?: {
    id: string;
    status: "running" | "failed" | "completed";
    deadline: number;
    calls: import("../quality/model_review").CallStat[];
    reason?: string;
  };
  rejected: string[];
  generated?: import("../quality/model_review").Generated;
  input_digest?: string;
  draft?: import("../profile/workspace_draft").WorkspaceDraft;
}

export function emptyPersonaContract(): PersonaContractV1 {
  return {
    schema_version: PERSONA_CONTRACT_SCHEMA_VERSION,
    identity: {
      common_zones: [],
      routine_context: [],
    },
    soul: {
      values: [],
    },
    memory: {
      long_term_habits: [],
      long_term_preferences: [],
      durable_commitments: [],
      recurring_patterns: [],
      important_non_temporal_facts: [],
    },
    rhythm: {
      weekday_bias: [],
      weekend_bias: [],
      morning_bias: [],
      afternoon_bias: [],
      evening_bias: [],
      late_night_bias: [],
    },
    appearance: {
      change_triggers: [],
      non_triggers: [],
      style_constraints: [],
    },
    scene: {
      plausible_locations: [],
      plausible_activities: [],
      rare_but_possible_scenes: [],
      implausible_or_rare_locations: [],
      implausible_or_rare_activities: [],
    },
    constraints: {
      must: [],
      should: [],
      avoid: [],
    },
  };
}
