/** Runs the real `runProcess` on the script in the first argument, with this runtime, and prints what it gave. */
import process from "node:process";
import { runProcess } from "@/host/headless.ts";

const [script = ""] = process.argv.slice(2);
const result = await runProcess([process.execPath, script], process.cwd(), {}).done;
process.stdout.write(JSON.stringify(result));
