import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import type { FactoryRead } from "@/github/factory-read.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { PAGE as page } from "@/web/assets.ts";

const SHA = "a".repeat(40);
const found: FactoryRead = {
  found: true,
  sha: SHA,
  files: {
    factory: `schemaVersion: "0.2.0"
name: Acme
repositories:
  - owner: acme
    name: app
workerDefaults:
  model: claude-sonnet-5-5
`,
    workers: { boss: "---\nworkerRole: foreman\n---\nRoute.\n" },
    directories: [],
    workerDirectories: {},
  },
  sources: [["factory.yaml", "b".repeat(64)]],
};
const stamp = (commit: string) =>
  currentStamp(
    {
      read: async () => ({
        config: parseConfig({ org: "acme", sources: [{ project: 1 }] }),
        sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode("a: 1")),
      }),
      payer: async () => IMPLICIT_POLICY,
      factory: async () => found,
    },
    "acme/app#7",
    commit,
  );

test("a picked role read at another commit than the stamp refuses the Start", async () => {
  expect((await stamp(SHA)).factory?.name).toBe("Acme");
  await expect(stamp("c".repeat(40))).rejects.toThrow("the factory changed");
});

test("the terms name the factory, its spec version and what was ignored", () => {
  const source = /\/\/ startTermsStart\n([\s\S]*?)\/\/ startTermsEnd/.exec(page)?.[1] ?? "";
  const { termsLine, termsTitle } = new Function(`${source}; return { termsLine, termsTitle };`)() as {
    termsLine(shown: object, now?: number): string;
    termsTitle(shown: object): string;
  };
  const shown = {
    labels: { bits: "write", payer: "org pays" },
    terms: {
      workItem: "acme/app#7",
      expiresAt: { value: 0 },
      budgetCeilingCents: { value: 500 },
      maxWriteRuns: { value: 1 },
      model: { value: { chosen: "claude-sonnet-5-5" } },
      bits: { value: {} },
      factory: { name: "Acme", specVersion: "0.2.0", ignored: ["automations", "scorers"] },
    },
  };
  for (const text of [termsLine(shown, 0), termsTitle(shown)]) {
    expect(text).toContain("factory Acme (spec 0.2.0)");
    expect(text).toContain("ignored: automations, scorers");
  }
});
