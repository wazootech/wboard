/**
 * What stands where a GitHub token would in a run that must not use the person's sign-in (#256, #399). It is here, and
 * imports nothing, because the host and an agent adapter both set it.
 */

/**
 * WITHHELD stands where a token would. It must not be empty: `gh` then reads the system's keyring, and `gh auth token`
 * prints the person's token.
 */
export const WITHHELD = "withheld-by-wboard";

/** TOKEN_NAMES are `gh`'s token variables: the first pair for github.com and ghe.com, the second for Enterprise. */
export const TOKEN_NAMES = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;
