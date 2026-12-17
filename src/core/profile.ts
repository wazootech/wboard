/**
 * ProfileId is a wboard-minted person key, `prof_<uuid>`. Never a GitHub account ID or login. It is scoped to one org:
 * each org's Durable Object mints its own, so one person in two orgs has two.
 */
export type ProfileId = `prof_${string}`;

/** Profile is an accountable person, with GitHub as the first linked identity. */
export interface Profile {
  id: ProfileId;
  /**
   * github is the linked account, recorded at link time; a later rename updates login, never id. `login` is a display
   * hint, never a lookup key.
   */
  github: { accountId: number; login: string; linkedAt: number };
  createdAt: number;
}
