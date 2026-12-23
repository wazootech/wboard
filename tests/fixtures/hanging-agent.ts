/**
 * A made-up agent that prints each argument as a line and then stays alive, as a program that stalls or never exits
 * does. It ends by itself after a minute, so a test that fails leaves nothing running for long.
 */
process.on("SIGTERM", () => {});
for (const line of process.argv.slice(2)) console.log(line);
setTimeout(() => {}, 60_000);
