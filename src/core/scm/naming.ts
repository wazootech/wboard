import { GITHUB, GITHUB_RULES } from "@/core/scm/github.ts";
import type { ProviderRef, WorkItemKind } from "@/core/scm/types.ts";

/** ProviderRules are what a provider decides about its repositories' names and dates. */
export interface ProviderRules {
  provider: ProviderRef;
  /** label is what a person calls the provider. */
  label: string;
  /** isName says whether a value has the form of a repository name there. */
  isName(name: unknown): boolean;
  /** nameKey is the form that two spellings of one name share. */
  nameKey(name: string): string;
  /** latestCreation is the latest a repository may have been created when the provider states `stated`, in ms. */
  latestCreation(stated: number): number;
  /** namesItem says whether a record's name for a work item or change is the item with this ID. Absent: unknown. */
  namesItem?(name: string, id: string): boolean;
  /** itemKind is the one kind a record gives the work item of this name, so it always hashes the same. Absent: unknown. */
  itemKind?(name: string): WorkItemKind;
  /** repositoryKey is the name key of the repository a record's text is in, or undefined. Absent: unknown. */
  repositoryKey?(text: string): string | undefined;
}

/**
 * providerRules gives the rules of a provider instance. A kind wboard has no adapter for gets the narrowest ones:
 * names compare exactly, so two are never taken for one, and a stated time is exact.
 */
export function providerRules(provider: ProviderRef): ProviderRules {
  if (provider.kind === GITHUB.kind) return { ...GITHUB_RULES, provider };
  const { isName } = GITHUB_RULES;
  return { provider, label: provider.kind, isName, nameKey: (name) => name, latestCreation: (stated) => stated };
}
