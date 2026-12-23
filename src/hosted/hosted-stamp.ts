import type { Fetch } from "@/core/fetch.ts";
import { cachedFactory } from "@/hosted/factory-cache.ts";
import { type RoleLister, type RoleResolver, roleLister, roleResolver } from "@/hosted/factory-role.ts";
import type { FactoryReader } from "@/hosted/factory-stamp.ts";
import { boardConfigRead } from "@/hosted/board-config.ts";
import { boardStamp } from "@/hosted/definition-stamp.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";

/** StampDeps is what a signed-in person's hosted board gives the stamp source. */
export interface StampDeps {
  org: string;
  session: { accessToken: string };
  fetch: Fetch;
  bindings?: PersonBindings;
  /** factory reads the starting repository's factory; off by default (`WBOARD_FACTORY`), and then nothing new is called. */
  factory?: boolean;
  /** readFactory reads a repository's factory as the signed-in person; called only while `factory` is on. */
  readFactory: FactoryReader;
}

/** hostedStamp is the stamp source of one person's board: the org's config read as them, and their factory read. */
export const hostedStamp = (deps: StampDeps, preview = false) =>
  boardStamp(
    () => boardConfigRead(deps.org, deps.session.accessToken, deps.fetch),
    deps.bindings,
    deps.factory ? cachedFactory(deps.session.accessToken, deps.readFactory, undefined, preview) : undefined,
  );

/** HostedRoles are the factory role lookups of one person's board. */
export interface HostedRoles {
  role: RoleResolver;
  roles: RoleLister;
}

/** hostedRoles reads roles from the starting repository's factory as the person; undefined while the switch is off. */
export function hostedRoles(deps: StampDeps, preview = false): HostedRoles | undefined {
  if (!deps.factory) return undefined;
  const { accessToken } = deps.session;
  const read = cachedFactory(accessToken, deps.readFactory, undefined, preview);
  const allow = async () => (await boardConfigRead(deps.org, accessToken, deps.fetch)).config.models?.allow ?? [];
  return { role: roleResolver(read, allow), roles: roleLister(read) };
}
