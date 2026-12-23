import { factoryOf, factorySourceOf, factoryStampOf } from "@/core/definition/build.ts";
import type { FactoryInput, FactoryStamp } from "@/core/definition/types.ts";
import type { FactoryRead } from "@/factory/types.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import type { Refusal } from "@/factory/types.ts";

/** FactoryReader reads one repository's factory as the starting person. */
export type FactoryReader = (repo: string) => Promise<FactoryRead>;

/** FactoryPin is what a factory adds to a stamp: its definition input, stamp record and source entry. */
export interface FactoryPin {
  input: FactoryInput;
  stamp: FactoryStamp;
  source: string;
  /** sha is the default branch commit the factory was read at; it is compared with a picked role's and never stored. */
  sha: string;
}

/** FactoryRefused is a Start refused because the repository's factory asks for something wboard will not honour. */
export class FactoryRefused extends Error {
  constructor(
    /**
     * refusals: each refused section and why. Only `section` is free of file values; `reason` may quote the found
     * schema version, so an event stores sections only.
     */
    readonly refusals: Refusal[],
    /** repo: the repository whose factory is refused, `owner/name`. */
    readonly repo: string,
    /** sha: the default branch commit the factory was read at. */
    readonly sha: string,
    /** ignored: names of warned and ignored sections. */
    readonly ignored: string[],
    /** total: how many sections were refused and how many names ignored in all, though both lists are cut. */
    readonly total: { refused: number; ignored: number } = { refused: refusals.length, ignored: ignored.length },
  ) {
    super(`the repository's factory is refused: ${refusals.map((r) => `${r.section}: ${r.reason}`).join("; ")}`);
  }
}

/** repoOf is the repository of a task id, the part before `#`. */
export const repoOf = (task: string): string => task.slice(0, Math.max(0, task.indexOf("#")));

/** factoryFlagOn says whether `WBOARD_FACTORY` turns factory reading on. It is off unless it is `on`, ignoring case and surrounding spaces. */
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
  const parsed = parseFactory(found.files, repo, found.at);
  if (!parsed.ok) {
    const total = { refused: parsed.refusedTotal, ignored: parsed.ignoredTotal };
    throw new FactoryRefused(parsed.refusals, repo, found.sha, parsed.ignored, total);
  }
  const { factory } = parsed;
  if (modelsAllow.length > 0) {
    const denied = factory.roles.filter((role) => !modelsAllow.includes(role.model));
    if (denied.length > 0)
      throw new FactoryRefused(
        denied.map((role) => ({ section: `workers/${role.name}`, reason: "model is not in models.allow" })),
        repo,
        found.sha,
        factory.ignored,
        { refused: denied.length, ignored: parsed.ignoredTotal },
      );
  }
  return {
    input: factoryOf(factory),
    stamp: factoryStampOf(factory),
    source: factorySourceOf(found.sources),
    sha: found.sha,
  };
}
