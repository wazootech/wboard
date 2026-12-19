import { CAPABILITIES, type ProviderProfile } from "@/core/scm/capability.ts";
import { GITHUB } from "@/core/scm/github.ts";

/** GITHUB_PROFILE says GitHub has every capability. A credential's limits show as `not_granted`, never as a changed profile. */
export const GITHUB_PROFILE: ProviderProfile = { provider: GITHUB, has: [...CAPABILITIES], lacks: {} };
