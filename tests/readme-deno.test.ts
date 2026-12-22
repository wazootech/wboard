import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** The package check runs these very flags, so the README must give them. */
test("the README's Deno commands carry the flags the package check runs", async () => {
  const deno = (await import(resolve("scripts/package_deno.ts"))) as Record<"ALL" | "READ" | "README_LS", string[]> & {
    FRESH: string;
  };
  const readme = readFileSync("README.md", "utf8");
  const spec = "npm:@wazootech/wboard";
  expect(readme).toContain(`\`deno run ${deno.FRESH} ${deno.README_LS.join(" ")} ${spec} ls\``);
  expect(readme).toContain(`deno install -g ${deno.FRESH} --name wboard ${deno.ALL.join(" ")} ${spec}`);
  for (const flag of deno.READ) expect(readme).toContain(`\`${flag}\``);
});
