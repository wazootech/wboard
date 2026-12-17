/** ProfileId is a wboard-minted person key, `prof_<uuid>`. Never a GitHub account ID or login. */
export type ProfileId = `prof_${string}`;

/** Profile is an accountable person, with GitHub as the first linked identity. */
export interface Profile {
  id: ProfileId;
  /** github is the linked account, recorded at link time; a later rename updates login, never id. */
  github: { accountId: number; login: string; linkedAt: number };
  createdAt: number;
}

/** profileKey is where a Profile is stored in an org's Durable Object KV. */
export const profileKey = (id: ProfileId): string => `profile:${id}`;

/** githubProfileKey is where the ProfileId of a GitHub account is stored, keyed on the account ID and never the login. */
export const githubProfileKey = (accountId: number): string => `github-profile:${accountId}`;
