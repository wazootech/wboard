import type { ChildProcess } from "node:child_process";

/** OUTPUT_IDLE_MS is how long stdout and stderr may stay silent, once their program has exited, before both are closed. */
export const OUTPUT_IDLE_MS = 1000;

/** OUTPUT_MAX_MS is the longest they are read after the exit, however much still arrives. */
export const OUTPUT_MAX_MS = 10_000;

/**
 * releaseOutput closes a child's stdout and stderr once it has exited and they fall silent. A process the child started
 * can inherit those pipes and outlive it, and the child's 'close' event waits for them. Each new chunk restarts the
 * wait, so output already written is read to its end. The other process is left running, since its parent is gone and it
 * cannot be told apart safely; its next write to these pipes fails. The function returned says whether a pipe was
 * still open when it was closed, so some process held it.
 */
export function releaseOutput(child: ChildProcess, idleMs = OUTPUT_IDLE_MS, maxMs = OUTPUT_MAX_MS): () => boolean {
  let held = false;
  child.once("exit", () => {
    const streams = [child.stdout, child.stderr];
    const deadline = Date.now() + maxMs;
    let heard = Date.now();
    let closed = false;
    for (const stream of streams) stream?.on("data", () => (heard = Date.now()));
    // Checked after the event loop has read the pipes, so a busy host does not mistake its own delay for silence.
    const check = () =>
      setImmediate(() => {
        if (closed) return;
        const now = Date.now();
        if (now - heard >= idleMs || now >= deadline) {
          held = streams.some((stream) => stream && !stream.readableEnded);
          return streams.forEach((stream) => stream?.destroy());
        }
        timer = setTimeout(check, Math.min(heard + idleMs, deadline) - now);
      });
    let timer = setTimeout(check, idleMs);
    child.once("close", () => {
      closed = true;
      clearTimeout(timer);
    });
  });
  return () => held;
}
