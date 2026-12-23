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

/** NOT_OWN_WORKTREE is said when the work folder is no longer the one wboard made, so nothing is delivered. */
export const NOT_OWN_WORKTREE =
  "the work folder is not as wboard made it, so nothing was delivered; see the host's log";

/** LINK_IN_WORK is said when a changed file is a link, or is reached through one. */
export const LINK_IN_WORK = "the work holds a link, so nothing was delivered; the host's log names it";

/** TOO_LARGE is said when the work holds a very large file, or very many files. */
export const TOO_LARGE = "the work holds a very large file or too many files; the host's log says which";

/** CREDENTIAL_FILE is said when a new file is named like one that holds a secret. */
export const CREDENTIAL_FILE = "the work adds a file that may hold a secret; the host's log names it";

/** UNSUPPORTED_FILE is said for a file git would filter, such as one in Git LFS, a nested repository or a bad name. */
export const UNSUPPORTED_FILE =
  "the work holds a file wboard cannot deliver, such as one in Git LFS or a nested repository; see the host's log";

/** COMMIT_FAILED is said when git could not commit; the work stays in the worktree. */
export const COMMIT_FAILED = "git could not commit the work, which stays in the worktree; see the host's log";
