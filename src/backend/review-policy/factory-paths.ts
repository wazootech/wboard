/**
 * FACTORY_ALWAYS_HUMAN lists the Open Factory Spec files a person must always review, beyond the defaults (#379). A
 * worker's instructions change what a run does, so a pull request touching one never auto-merges. It is not part of
 * the hashed policy: only the gate reads it.
 */
export const FACTORY_ALWAYS_HUMAN: readonly string[] = Object.freeze(["workers/*/worker.md"]);
