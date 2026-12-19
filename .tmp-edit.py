import os
os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/src")


def edit(p, pairs):
    s = open(p, encoding="utf-8").read()
    for a, b in pairs:
        if a not in s:
            raise SystemExit(f"missing in {p}: {a[:60]}")
        s = s.replace(a, b, 1)
    open(p, "w", encoding="utf-8", newline="\n").write(s)


edit("hosted/board-config.ts", [
    ('import type { Fetch } from "@/github/client.ts";\n',
     'import { sourceOf } from "@/core/definition/build.ts";\nimport type { Fetch } from "@/github/client.ts";\n\n'
     '/** ConfigRead is a parsed `wboard.yml` and the identity of the raw bytes it came from. */\n'
     'export interface ConfigRead {\n  config: Config;\n'
     '  /** sourceHash is `.github/wboard.yml:<sha256 of the raw bytes>`; the text itself is never kept. */\n  sourceHash: string;\n}\n'),
    ('export async function fetchBoardConfig(org: string, token: string | undefined, fetcher: Fetch): Promise<Config> {\n',
     'export async function fetchBoardConfig(org: string, token: string | undefined, fetcher: Fetch): Promise<Config> {\n'
     '  return (await fetchBoardConfigWithSource(org, token, fetcher)).config;\n}\n\n'
     '/** fetchBoardConfigWithSource is fetchBoardConfig that also returns the hash of the file\'s raw bytes. */\n'
     'export async function fetchBoardConfigWithSource(\n  org: string,\n  token: string | undefined,\n  fetcher: Fetch,\n): Promise<ConfigRead> {\n'),
    ('  let document: unknown;\n  try {\n    document = parseYaml(await response.text());',
     '  let document: unknown;\n  const text = await response.text();\n  try {\n    document = parseYaml(text);'),
    ('    return parseConfig(isRecord(document) ? { org, ...document } : document);',
     '    const config = parseConfig(isRecord(document) ? { org, ...document } : document);\n'
     '    return { config, sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode(text)) };'),
])

edit("hosted/board.ts", [
    ('import { fetchBoardConfig } from', 'import { IMPLICIT_POLICY, policyOf } from "@/backend/org-policy.ts";\nimport { currentStamp } from "@/hosted/definition-stamp.ts";\nimport { type ConfigRead, fetchBoardConfigWithSource } from'),
    ('const configs = keyedCache<Config>(60_000);', 'const configs = keyedCache<ConfigRead>(60_000);'),
    ('export const boardConfig = (org: string, token: string, fetcher: Fetch): Promise<Config> =>\n  configs(org, () => fetchBoardConfig(org, token, fetcher));',
     'export const boardConfig = async (org: string, token: string, fetcher: Fetch): Promise<Config> =>\n'
     '  (await boardConfigRead(org, token, fetcher)).config;\n\n'
     '/** boardConfigRead is boardConfig with the hash of the file\'s raw bytes beside it. */\n'
     'export const boardConfigRead = (org: string, token: string, fetcher: Fetch): Promise<ConfigRead> =>\n'
     '  configs(org, () => fetchBoardConfigWithSource(org, token, fetcher));'),
    ('  const hosts: HostStartDeps', '  const stamp = () =>\n    currentStamp({\n      read: () => boardConfigRead(org, session.accessToken, deps.fetch),\n'
     '      payer: async () => (deps.bindings ? policyOf(await deps.bindings.orgBindings()) : IMPLICIT_POLICY),\n    });\n  const hosts: HostStartDeps'),
    ('    presence,\n    now: Date.now,\n  };\n  const local', '    presence,\n    now: Date.now,\n    stamp,\n  };\n  const local'),
    ('models, now: Date.now, tools };', 'models, now: Date.now, tools, stamp };'),
])

edit("backend/review-policy/policy.ts", [
    ('const KEYS: readonly string[]',
     '/** orgReviewPolicy is the review policy every org has today; the reviewer and the definition stamp both take it here. */\n'
     'export const orgReviewPolicy = (): Readonly<ReviewPolicy> => DEFAULT_REVIEW_POLICY;\n\nconst KEYS: readonly string[]'),
])
edit("backend/review-policy/reviewer.ts", [
    ('import { DEFAULT_REVIEW_POLICY, MAX_ROUNDS,', 'import { MAX_ROUNDS, orgReviewPolicy,'),
    ('policy: DEFAULT_REVIEW_POLICY,', 'policy: orgReviewPolicy(),'),
])

edit("hosted/start-reserve.ts", [
    ('import type { StartTermsView', 'import type { DefinitionStamp } from "@/core/definition/types.ts";\nimport type { StartTermsView'),
    ('  supersedes?: string;\n}', '  supersedes?: string;\n  /** definition is the stamp the terms carry; a preview and its grant use the same one. */\n  definition?: DefinitionStamp;\n}'),
])
open("hosted/start-reserve.ts", "a", encoding="utf-8", newline="\n").write('''
/** withStamp adds the current definition stamp to the shown terms, when there is a source of one. */
export async function withStamp(
  shown: ShownTerms,
  stamp?: () => Promise<DefinitionStamp | undefined>,
): Promise<ShownTerms> {
  const definition = await stamp?.();
  return definition ? { ...shown, definition } : shown;
}
''')

STAMP_FIELD = '  /** stamp reads the definition identity a new delegation is granted under (#303). */\n  stamp?: () => Promise<DefinitionStamp | undefined>;\n}'
edit("hosted/cloud-start.ts", [
    ('  tools?: { url: string; issue: IssueSessionToken };\n}', '  tools?: { url: string; issue: IssueSessionToken };\n' + STAMP_FIELD),
    ('import type { Payer }', 'import type { DefinitionStamp } from "@/core/definition/types.ts";\nimport type { Payer }'),
    ('reserveRun(internal, bare, allowed, delegation, shown);', 'reserveRun(internal, bare, allowed, delegation, await withStamp(shown ?? {}, deps.stamp));'),
    ('import { reserveRun, type ShownTerms }', 'import { reserveRun, type ShownTerms, withStamp }'),
])
edit("hosted/host-start.ts", [
    ('  now: () => number;\n}', '  now: () => number;\n' + STAMP_FIELD),
    ('import type { RunRecord }', 'import type { DefinitionStamp } from "@/core/definition/types.ts";\nimport type { RunRecord }'),
    ('  const shown = supersedes ? { supersedes } : {};', '  const shown = await withStamp(supersedes ? { supersedes } : {}, deps.stamp);'),
    ('import { reserveRun, TermsChanged }', 'import { reserveRun, TermsChanged, withStamp }'),
])
edit("hosted/cloud-terms.ts", [
    ('      supersedes: request.supersedes,\n    });', '      supersedes: request.supersedes,\n      definition: await deps.stamp?.(),\n    });'),
])

open("hosted/definition-stamp.ts", "w", encoding="utf-8", newline="\n").write('''import type { OrgPolicy } from "@/backend/payer.ts";
import { orgReviewPolicy } from "@/backend/review-policy/policy.ts";
import { definitionOf, envelopeOf } from "@/core/definition/build.ts";
import { stampOf } from "@/core/definition/hash.ts";
import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { ConfigRead } from "@/hosted/board-config.ts";

/** StampSources is where a stamp's inputs come from. */
export interface StampSources {
  /** read gives the org's `wboard.yml` and the hash of its raw bytes. */
  read: () => Promise<ConfigRead>;
  /** payer gives the org's payer policy. */
  payer: () => Promise<OrgPolicy>;
}

/**
 * currentStamp is the definition identity a grant made now would carry: the config's `models.default` and the review
 * policy, the org's payer policy and configured model allowlist, and the hash of `wboard.yml`. It never reads the
 * paying key's model list or a request's cap.
 */
export async function currentStamp(sources: StampSources): Promise<DefinitionStamp> {
  const [{ config, sourceHash }, payer] = await Promise.all([sources.read(), sources.payer()]);
  const definition = definitionOf({ modelsDefault: config.models?.default ?? "", review: orgReviewPolicy() });
  const envelope = envelopeOf({ modelsAllow: config.models?.allow ?? [], payer });
  return stampOf({ definition, envelope }, [sourceHash]);
}
''')

# worker side
edit("core/delegation/start-terms.ts", [
    ('import { labelOf }', 'import type { DefinitionStamp } from "@/core/definition/types.ts";\nimport { labelOf }'),
    ('  profile: ProfileId;\n  now: number;\n}', '  profile: ProfileId;\n  now: number;\n  /** definition is the identity the grant is stamped with; without it the stamps are null. */\n  definition?: DefinitionStamp;\n}'),
    ('    definitionHash: null,\n    sourceHashes: null,\n    envelopeHash: null,',
     '    definitionHash: input.definition?.definitionHash ?? null,\n    sourceHashes: input.definition?.sourceHashes ?? null,\n    envelopeHash: input.definition?.envelopeHash ?? null,'),
])
edit("worker/start-grant.ts", [
    ('import { signatureOf', 'import { checkStamp } from "@/worker/stamp-check.ts";\nimport type { DefinitionStamp } from "@/core/definition/types.ts";\nimport { signatureOf'),
    ('  supersedes?: string;\n}', '  supersedes?: string;\n  /** definition is the identity the terms are stamped with (#303). */\n  definition?: DefinitionStamp;\n}'),
    ('  return undefined;\n}\n\n/**\n * startGrant', '  return checkStamp(request.definition);\n}\n\n/**\n * startGrant'),
    ('    profile,\n    now: deps.now(),\n  });', '    profile,\n    now: deps.now(),\n    definition: request.definition,\n  });'),
])
open("worker/stamp-check.ts", "w", encoding="utf-8", newline="\n").write('''import type { DefinitionStamp } from "@/core/definition/types.ts";

/** MAX_TEXT is the longest one source entry, and the joined list, may be. */
const MAX_TEXT = 200;

/** checkStamp says why a sent definition stamp is malformed, or undefined when it is absent or sound. */
export function checkStamp(stamp: DefinitionStamp | undefined): string | undefined {
  if (stamp === undefined) return undefined;
  const { definitionHash, envelopeHash, sourceHashes } = stamp ?? {};
  if (typeof definitionHash !== "string" || typeof envelopeHash !== "string") return "a definition stamp holds hashes";
  const sources = sourceHashes as unknown;
  if (!Array.isArray(sources) || sources.length > 2 || sources.some((s) => typeof s !== "string" || s.length > MAX_TEXT))
    return "a definition stamp holds at most two sources of at most 200 characters";
  if (sources.join(",").length > MAX_TEXT) return "the stamp's sources are over 200 characters";
  return undefined;
}
''')

# log
edit("core/log/schema.ts", [
    ('  "models",\n  "supersedes",\n] as const;', '  "models",\n  "supersedes",\n  "envelope_hash",\n  "sources",\n] as const;'),
])
edit("worker/delegation-events.ts", [
    ('  if (d.supersedes) detail.supersedes = d.supersedes;\n  return detail;',
     '  if (d.supersedes) detail.supersedes = d.supersedes;\n  if (t.envelopeHash) detail.envelope_hash = t.envelopeHash;\n  if (t.sourceHashes) detail.sources = t.sourceHashes.join(",");\n  return detail;'),
    ('    this.emit("delegation_draft_created", d, at, { actor: human(d.delegator), detail: termDetail(d) });',
     '    const over = { actor: human(d.delegator), detail: termDetail(d), definition_hash: d.granted.definitionHash };\n    this.emit("delegation_draft_created", d, at, over);'),
    ('    this.emit("delegation_granted", d, at, { actor: human(by), detail: termDetail(d) });',
     '    const over = { actor: human(by), detail: termDetail(d), definition_hash: d.granted.definitionHash };\n    this.emit("delegation_granted", d, at, over);'),
])
