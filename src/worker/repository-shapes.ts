import type { BindingRef, ProviderRef, RepoId } from "@/core/scm/types.ts";

/** Sighting is a repository as a provider answered for it: its stable ID and the name it has now. */
export interface Sighting {
  provider: ProviderRef;
  /** id is the provider's own repository ID. GitHub: the numeric `id`. */
  id: string;
  /** name is `owner/repo` as the provider spells it now. */
  name: string;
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
  bindings: { ref: BindingRef; boundAt: number }[];
  /** names are the periods, oldest first. A name is here once per period it was held. */
  names: NamePeriod[];
}
