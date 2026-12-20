import { factoryOf, factorySourceOf, factoryStampOf } from "@/core/definition/build.ts";
import type { FactoryInput, FactoryStamp } from "@/core/definition/types.ts";
import type { Fetch } from "@/core/fetch.ts";
import { type FactoryRead, readFactory } from "@/github/factory-read.ts";
import { parseFactory } from "@/factory/factory-file.ts";

/** FactoryReader reads one repository's factory as the starting person. */
export type FactoryReader = (repo: string) => Promise<FactoryRead>;

/** FactoryPin is what a factory adds to a stamp: its definition input, stamp record and source entry. */
export interface FactoryPin {
  input: FactoryInput;
  stamp: FactoryStamp;
  source: string;
}

/** FactoryRefused is a Start refused because the repository's factory asks for something wboard will not honour. */
export class FactoryRefused extends Error {
  constructor(readonly reasons: string[]) {
    super(`the repository's factory is refused: ${reasons.join("; ")}`);
  }
}

/** factoryReader is the person's factory reader, or undefined while the switch is off so nothing new is called. */
export const factoryReader = (on: boolean | undefined, token: string, fetcher: Fetch): FactoryReader | undefined =>
  on ? (repo) => readFactory(repo, token, fetcher) : undefined;

/** repoOf is the repository of a task id, the part before `#`. */
export const repoOf = (task: string): string => task.slice(0, Math.max(0, task.indexOf("#")));

/** factoryFlagOn says whether `WBOARD_FACTORY` turns factory reading on. It is off unless it is exactly `on`. */
export const factoryFlagOn = (value: string | undefined): boolean => value?.trim().toLowerCase() === "on";

/**
 * factoryPin reads the task's repository factory and returns what it adds to the stamp, or undefined when the
 * repository has none. It throws FactoryRefused when the factory is invalid, or names a model the org does not allow
 * (never clamped); a failed read throws too, and never reads as "no factory".
 */
export async function factoryPin(
  read: FactoryReader,
  task: string,
  modelsAllow: readonly string[],
): Promise<FactoryPin | undefined> {
  const repo = repoOf(task);
  const found = await read(repo);
  if (!found.found) return undefined;
  const parsed = parseFactory(found.files, repo);
  if (!parsed.ok) throw new FactoryRefused(parsed.refusals.map((r) => `${r.section}: ${r.reason}`));
  const { factory } = parsed;
  if (modelsAllow.length > 0) {
    const denied = factory.roles.filter((role) => !modelsAllow.includes(role.model));
    if (denied.length > 0)
      throw new FactoryRefused(denied.map((role) => `workers/${role.name}: model is not in models.allow`));
  }
  return { input: factoryOf(factory), stamp: factoryStampOf(factory), source: factorySourceOf(found.sources) };
}
