import type { BindingRef, ProviderRef, RepoId } from "@/core/scm/types.ts";

/** Sighting is a repository as a provider answered for it when a Start asked. */
export interface Sighting {
  provider: ProviderRef;
  /** id is the provider's own repository ID. GitHub: the numeric `id`. */
  id: string;
  /** name is `owner/repo` as the provider spells it now. */
  name: string;
  /** providerCreatedAt is when the provider says the repository was made, not when wboard first saw it. */
  providerCreatedAt: number | null;
  /** readAt is when the read that answered this started. */
  readAt: number;
  /** runId is the run started on it, absent for the read made before a run is reserved. */
  runId?: string;
  /** askedName is the `owner/repo` the Start named, which may be an older name than `name`. It goes with `runId`. */
  askedName?: string;
}

/** RunRepository is the repository one run was started on. */
export interface RunRepository {
  repo: RepoId;
  askedName: string;
  at: number;
}

/** NamePeriod is an unbroken stretch of sightings of one repository under one name. */
export interface NamePeriod {
  provider: ProviderRef;
  name: string;
  firstSeen: number;
  lastSeen: number;
}

/** RegisteredRepository is what the registry holds about one repository. */
export interface RegisteredRepository {
  id: RepoId;
  createdAt: number;
  providerCreatedAt: number | null;
  bindings: { ref: BindingRef; boundAt: number }[];
  /** names are the periods, oldest first. A name is here once per period it was held. */
  names: NamePeriod[];
}
