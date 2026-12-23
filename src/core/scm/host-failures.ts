/**
 * What the server is told of a host run that failed before its agent began working (#518, #399). Git's output and local
 * paths stay in the host's log. Each fits REASON_MAX.
 */

/** NO_CHECKOUT is said when the host has no clone of the repository. */
export const NO_CHECKOUT = "this host has no checkout of the repository; the host's log says where it looked";

/** GIT_FAILED is said when git could not fetch, or could not make the worktree or the reviewer's clone. */
export const GIT_FAILED = "git could not prepare the work folder; the host's log says why";

/** NO_PROGRAM is said when the agent's program is missing, or cannot be started without a shell. */
export const NO_PROGRAM = "this host could not start the agent's program; the host's log says why";

/** GIT_MISSING is said when the host cannot find git. */
export const GIT_MISSING = "this host cannot find git; install git on it, then restart `wboard host`";

/** DISK_FULL is said when the host's disk has no room. */
export const DISK_FULL = "this host's disk is full; free some space and start again";

/** IN_THE_WAY is said when the reviewer's folder exists and is not one wboard made for this run. */
export const IN_THE_WAY = "a folder in the way of the review is left alone; the host's log names it";

/** NOT_STARTED is said of any other failure on the host whose text wboard did not write. */
export const NOT_STARTED = "the run could not finish on this host; the host's log says why";

/** NEVER_BEGAN is said when wboard ended an agent that started but showed no work within its start limit. */
export const NEVER_BEGAN =
  "the agent did no work in 10 minutes and was ended; check it runs commands on this host, then start again";
