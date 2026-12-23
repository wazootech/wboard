import { Said } from "@/core/scm/transient.ts";
import type { FactoryRoleRef } from "@/core/run.ts";
import { type FactoryReader, FactoryRefused, repoOf } from "@/hosted/factory-stamp.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import { safeName } from "@/factory/limits.ts";

/** RolePick is a startable role of the task's repository factory, resolved at the default branch commit. */
export interface RolePick extends FactoryRoleRef {
  /** model is the role's effective model; it wins over whatever the page sent. */
  model: string;
}

/** RoleResolver names a role of the task's repository factory, or throws why it cannot be started. */
export type RoleResolver = (task: string, role: string) => Promise<RolePick>;

/** RoleList is the factory roles a Start can take, or a reason they could not be read. */
export interface RoleList {
  roles: string[];
  /** reason explains why roles could not be read; absent when the read succeeded. */
  reason?: string;
}

/** RoleLister lists the startable roles of the task's repository factory. */
export type RoleLister = (task: string) => Promise<RoleList>;

/** CLOUD_ROLE_REFUSAL is why a cloud Start with a role is refused in v1. */
export const CLOUD_ROLE_REFUSAL = "Roles run on a host; start this role on one of your hosts.";

/**
 * roleResolver resolves a role against the factory read as the starting person. A foreman, an undeclared role, a
 * repository without a factory, a factory that is refused and a model outside `models.allow` all throw.
 */
export function roleResolver(read: FactoryReader, modelsAllow: () => Promise<readonly string[]>): RoleResolver {
  return async (task, role) => {
    const repo = repoOf(task);
    const found = await read(repo);
    if (!found.found) throw new Said("this repository has no factory, so it has no roles");
    const parsed = parseFactory(found.files, repo, found.at);
    if (!parsed.ok) {
      const total = { refused: parsed.refusedTotal, ignored: parsed.ignoredTotal };
      throw new FactoryRefused(parsed.refusals, repo, found.sha, parsed.ignored, total);
    }
    const { factory } = parsed;
    const wanted = factory.roles.find((candidate) => candidate.name === role);
    if (!wanted) throw new Said(`the factory declares no role ${safeName(role)}`);
    if (wanted.name === factory.coordinator) throw new Said(`${safeName(role)} is the foreman, which is not startable`);
    const allow = await modelsAllow();
    if (allow.length > 0 && !allow.includes(wanted.model)) {
      const denied = [{ section: `workers/${wanted.name}`, reason: "model is not in models.allow" }];
      const total = { refused: denied.length, ignored: parsed.ignoredTotal };
      throw new FactoryRefused(denied, repo, found.sha, factory.ignored, total);
    }
    return { name: wanted.name, sha: found.sha, promptHash: wanted.promptHash, model: wanted.model };
  };
}

/** roleLister lists every worker except the foreman. An unreadable or refused factory reports a reason, never an empty list. */
export function roleLister(read: FactoryReader): RoleLister {
  return async (task) => {
    const repo = repoOf(task);
    let found;
    try {
      found = await read(repo);
    } catch {
      return { roles: [], reason: "Could not read this factory's roles." };
    }
    if (!found.found) return { roles: [] };
    const parsed = parseFactory(found.files, repo, found.at);
    if (!parsed.ok) {
      // The person read these files, so the refused sections and why are theirs to see; no repository is named here.
      const why = parsed.refusals.map((r) => `${r.section}: ${r.reason}`).join("; ");
      return { roles: [], reason: `The factory is refused: ${why}`.slice(0, 300) };
    }
    return {
      roles: parsed.factory.roles.filter((r) => r.name !== parsed.factory.coordinator).map((r) => r.name),
    };
  };
}
