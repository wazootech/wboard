/**
 * Starts a process that inherits only stdout and outlives this one, then prints that process's ID, a large report in
 * Claude Code's JSON, and exits 0.
 */
const process = require("node:process");
const { spawn } = require("node:child_process");

const held = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
  stdio: ["ignore", "inherit", "ignore"],
  detached: true,
});
held.unref();
const result = `${held.pid}\n${"x".repeat(2_000_000)}\nWBOARD: DONE https://github.com/acme/app/pull/9`;
process.stdout.write(JSON.stringify({ type: "result", is_error: false, result }));
