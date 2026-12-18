def sub(p, pairs):
    s = open(p, encoding="utf-8").read()
    for a, b in pairs:
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    open(p, "w", encoding="utf-8", newline="").write(s)

sub('src/worker/sessions.ts', [
 ('import type { SessionRecord }', 'import { delegationSpend } from "@/core/delegation/spend.ts";\nimport type { DelegationId, DelegationSpend } from "@/core/delegation/types.ts";\nimport type { SessionRecord }'),
 ("  /** get returns one session by wboard's ID. */", "  /** spendFor sums the runs under a delegation against its ceiling, as one query (#268). */\n  spendFor(delegation: DelegationId, ceilingCents: number): DelegationSpend {\n    return delegationSpend(delegation, ceilingCents, this.rows(\"delegation = ?\", delegation));\n  }\n\n  /** get returns one session by wboard's ID. */"),
])
sub('src/worker/reserve.ts', [
 ('import type { SessionStore }', 'import type { DelegationId } from "@/core/delegation/types.ts";\nimport type { DelegationStore } from "@/worker/delegations.ts";\nimport type { SessionStore }'),
 ('export function reserveStart(store: SessionStore, wanted: SessionRecord): Reservation {', 'export function reserveStart(store: SessionStore, wanted: SessionRecord, delegations?: DelegationStore): Reservation {'),
 ('  if (holder) return { kind: "conflict", holder };\n  store.add(session);', '  if (holder) return { kind: "conflict", holder };\n  const over = ceilingRefusal(store, delegations, session);\n  if (over) return { kind: "refused", reason: over };\n  store.add(session);'),
 ('const STATUS:', '''/**
 * ceilingRefusal parks the delegation and returns why when the run's cap does not fit in what the delegation has left
 * (#268). It switches no payer and starts nothing; a person decides whether to supersede, narrow, or retract.
 */
function ceilingRefusal(store: SessionStore, delegations: DelegationStore | undefined, run: SessionRecord) {
  if (!delegations || !run.delegation) return undefined;
  const id = run.delegation as DelegationId;
  const ceiling = delegations.guard(id).effective.budgetCeilingCents.value;
  const { remainingCents } = store.spendFor(id, ceiling);
  if (run.budgetCents <= remainingCents) return undefined;
  delegations.park(id, "ceiling");
  return `the delegation's budget ceiling is reached (${remainingCents} of ${ceiling} cents left)`;
}

const STATUS:'''),
])
s = open('src/worker/start-grant.ts', encoding="utf-8").read()
s = s.replace('delegation: held.id, profile })', 'delegation: held.id, profile }, deps.delegations)').replace('delegation: granted.id, profile })', 'delegation: granted.id, profile }, deps.delegations)')
open('src/worker/start-grant.ts', 'w', encoding="utf-8", newline="").write(s)
sub('src/worker/sessions-route.ts', [
 ('import type { SessionRecord }', 'import type { SessionRecord }'),
 ('import type { EventLog }', 'import type { DelegationStore } from "@/worker/delegations.ts";\nimport type { EventLog }'),
 ('export async function handleSessions(request: Request, store: SessionStore, log?: EventLog): Promise<Response> {', 'export async function handleSessions(\n  request: Request,\n  store: SessionStore,\n  log?: EventLog,\n  delegations?: DelegationStore,\n): Promise<Response> {'),
 ('    const task = url.searchParams.get("task");\n    if (task)', '    const spent = url.searchParams.get("spend");\n    if (spent && delegations) {\n      const d = delegations.get(spent);\n      if (!d) return json(404, { error: "no such delegation" });\n      return json(200, store.spendFor(d.id, d.effective.budgetCeilingCents.value));\n    }\n    const task = url.searchParams.get("task");\n    if (task)'),
 ('reserveStart(store, record)', 'reserveStart(store, record, delegations)'),
 (' * - `POST reserve`', ' * - `GET ?spend=<delegation>` returns that delegation\'s `DelegationSpend` (#268).\n * - `POST reserve`'),
])
sub('src/worker/durable-object.ts', [('handleSessions(request, this.sessions(), this.events())', 'handleSessions(request, this.sessions(), this.events(), this.delegations())')])
sub('src/worker/internal.ts', [
 ('import type { SessionRecord }', 'import type { DelegationSpend } from "@/core/delegation/types.ts";\nimport type { SessionRecord }'),
 ('  /** lease renews', '  /** delegationSpend is what a delegation has settled, reserved, and left (#268), or undefined for an unknown one. */\n  delegationSpend(id: string): Promise<DelegationSpend | undefined>;\n  /** lease renews'),
 ('    async lease(action', '    async delegationSpend(id) {\n      const response = await call("GET", `${SESSIONS_PATH}?spend=${encodeURIComponent(id)}`);\n      return response.ok ? ((await response.json()) as DelegationSpend) : undefined;\n    },\n    async lease(action'),
])
sub('src/core/spend.ts', [
 ('  startedAt: number;\n  /** When the session ended', '  startedAt: number;\n  /** The delegation the run sat under (#268). Absent only on legacy rows. */\n  delegation?: string;\n  /** When the session ended'),
 ('capCents, startedAt, endedAt, unknown } = record;', 'capCents, startedAt, endedAt, unknown, delegation } = record;'),
 ('  if (unknown !== undefined &&', '  if (delegation !== undefined && !name(delegation)) return undefined;\n  if (unknown !== undefined &&'),
 ('    ...(unknown !== undefined && { unknown }),', '    ...(unknown !== undefined && { unknown }),\n    ...(delegation !== undefined && { delegation }),'),
])
sub('src/backend/records.ts', [
 ('    ...(!record.delegation && { legacy: true as const }),', '    ...(record.delegation ? { delegation: record.delegation } : { legacy: true as const }),'),
])
