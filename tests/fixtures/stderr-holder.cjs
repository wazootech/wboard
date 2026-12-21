/** Starts a process that inherits only stderr and outlives this one, prints that process's ID, and exits 3. */
const process = require("node:process");
const { spawn } = require("node:child_process");

const held = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
  stdio: ["ignore", "ignore", "inherit"],
  detached: true,
});
held.unref();
process.stdout.write(String(held.pid));
process.stderr.write("boom\n");
process.exitCode = 3;
