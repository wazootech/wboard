import { Said } from "@/core/scm/transient.ts";
import { factoryOf, factorySourceOf, factoryStampOf } from "@/core/definition/build.ts";
import { bindingKey } from "@/core/scm/check.ts";
import type { BindingRef } from "@/core/scm/types.ts";
import type { FactoryInput, FactoryStamp } from "@/core/definition/types.ts";
import type { FactoryRead } from "@/factory/types.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import type { Refusal } from "@/factory/types.ts";

/** FactoryReader reads one repository's factory as the starting person; `fresh` passes a cached read by. */
export type FactoryReader = (repo: string, fresh?: boolean) => Promise<FactoryRead>;

/** OwnRead is a Start's own read of its repository, made when called: the provider's ID, or undefined. */
export type OwnRead = () => Promise<BindingRef | undefined>;

/** MOVED is why a Start is refused when its repository and its factory's are not one. */
const MOVED = "this repository's name leads to another repository than its factory was read from: try again";

const moved = (read?: BindingRef, started?: BindingRef) =>
  !!read && !!started && bindingKey(read) !== bindingKey(started);

/**
 * readAsStarted reads the factory, and for a Start holds it to the Start's own read, made after it: the same ID before
 * the files and after them proves whose files they are. A cached read, or a name that moved, is read once more. `at`
 * proves membership, so it is left out when the Start could not read its repository.
 */
async function readAsStarted(read: FactoryReader, repo: string, own?: OwnRead) {
  let found = await read(repo);
  if (!own) return { found, at: found.at };
  let started = await own();
  if (moved(found.at, started)) {
    found = await read(repo, true);
    started = await own();
  }
  if (moved(found.at, started)) throw new Said(MOVED);
  return { found, at: started && found.at };
}

/** FactoryPin is what a factory adds to a stamp: its definition input, stamp record and source entry. */
export interface FactoryPin {
  input: FactoryInput;
  stamp: FactoryStamp;
  source: string;
  /** sha is the default branch commit the factory was read at; it is compared with a picked role's and never stored. */
  sha: string;
}

/** FactoryRefused is a Start refused because the repository's factory asks for something wboard will not honour. */
export class FactoryRefused extends Said {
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
 * (never clamped); a failed read throws too, and never reads as "no factory". `own` is given by a Start, not a preview.
 */
export async function factoryPin(
  read: FactoryReader,
  task: string,
  modelsAllow: readonly string[],
  own?: OwnRead,
): Promise<FactoryPin | undefined> {
  const repo = repoOf(task);
  const { found, at } = await readAsStarted(read, repo, own);
  if (!found.found) return undefined;
  const parsed = parseFactory(found.files, repo, at);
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
