/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
/**
 * Route-guard REGRESSION test. Middleware lets every `/api/*` through to self-
 * guard, so each route handler MUST carry its own gate. Next route handlers
 * cannot be imported under `node --test` (they pull `next`), so this suite reads
 * the source and asserts the gate is wired — a cheap tripwire against a fail-open
 * regression. The behavioural proofs live in the matching lib unit tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative } from 'node:path';

const OSUI = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(resolve(OSUI, p), 'utf8');

// ---------------------------------------------------------------------------
// Guard-pattern recognition (route-wrapper migration, wave 1).
//
// Middleware is fail-open by design, so EVERY api route handler must carry its
// own session gate. Historically that gate was an inline `requireUser()` /
// `requireAdmin()` / `requirePrincipal()` / `adminCtx()` call. The route-wrapper
// migration introduces `withRoute(...)`, which runs that same gate internally
// (its default gate is `requireUser`; an explicit `gate:` opt swaps it). So a
// handler wrapped in `withRoute(` IS guarded — this predicate accepts it as an
// equal-standing guard pattern. It stays STRICT: a route carrying NEITHER an
// inline gate NOR `withRoute(` is ungated and must fail (proven below).
//
// Deliberate exceptions (documented, not accidental): a small set of routes are
// intentionally UNAUTHENTICATED (cluster-internal sidecar endpoints) — they are
// listed explicitly so the sweep can assert "guarded OR a known exception",
// never silently pass an ungated route.
// A route is "guarded" if it reads the session (`requireUser`/`requireAdmin`/
// `requirePrincipal`/`adminCtx`/`currentUser`) or wraps the handler in
// `withRoute` (which runs `requireUser` internally by default). `currentUser` is
// the softer read used by routes that handle the anon case themselves (auth/me,
// oauth callbacks that redirect, cost checks) — still a real session read, not
// fail-open. `withRoute` matches with OR without generics (`withRoute(` /
// `withRoute<…>(`).
const GUARD_TOKENS = /requireUser|requireAdmin|requirePrincipal|adminCtx|currentUser|withRoute\s*[<(]/;
const isGuarded = (src: string) => GUARD_TOKENS.test(src);

test('GAP 1: every platform/* route requires admin', () => {
  for (const p of ['app/api/platform/toggle/route.ts', 'app/api/platform/components/route.ts', 'app/api/platform/doc/route.ts']) {
    const src = read(p);
    assert.match(src, /requireAdmin/, `${p} must call requireAdmin`);
  }
});

test('GAP 2: the agents-systems create route no longer accepts a client visibility; a promote route exists', () => {
  const create = read('app/api/agents/systems/route.ts');
  assert.doesNotMatch(create, /body\.visibility/, 'create must not read a client visibility');
  assert.ok(existsSync(resolve(OSUI, 'app/api/agents/systems/[id]/promote/route.ts')), 'promote route exists');
  // Promotion runs through the governed ladder entry (promoteOrRequest → seam), never a
  // direct promoteSystem back door; a non-approver owner files a request instead of 403.
  assert.match(read('app/api/agents/systems/[id]/promote/route.ts'), /promoteOrRequest|promoteThroughSeam/);
});

test('GAP 3: data-product import gates on Builder+ (rank-based — domain_admin inherits)', () => {
  assert.match(read('tabs/data/lib/store.ts'), /!roleAtLeast\(importer\.role, 'builder'\)/, 'importProduct gates Builder+');
});

test('GAP 7 (consolidation): the duplicate governance users route is GONE; user admin is the single Admin surface', () => {
  // The Governance "Users & access" component + /api/governance/users route
  // duplicated Admin → Users & Access (same `users` store). They were removed in
  // the Governance/Admin consolidation; Admin (/api/platform-admin/access) is the
  // single canonical user-admin surface.
  assert.ok(!existsSync(resolve(OSUI, 'app/api/governance/users/route.ts')), 'duplicate governance users route deleted');
  assert.ok(!existsSync(resolve(OSUI, 'tabs/governance/ui/UsersAccess.tsx')), 'orphaned governance UsersAccess component deleted');
  // The domain_admin scoping predicates still exist (pure + unit-tested) in
  // lib/governance/roles.ts so the capability model is preserved for reuse.
  const roles = read('core/policy/roles.ts');
  for (const pred of ['canAdministerUsers', 'userAdminInScope', 'canTouchUser', 'canManageRole']) {
    assert.match(roles, new RegExp(pred), `${pred} predicate preserved in roles.ts`);
  }
});

test('GAP 8 (4-rank migration): the Platform-group user routes stay requireAdmin (tab gating from 0.1.31 not reopened)', () => {
  for (const p of ['app/api/users/route.ts', 'app/api/users/[id]/route.ts']) {
    assert.match(read(p), /requireAdmin/, `${p} must stay admin-only`);
  }
  assert.match(read('app/api/platform-admin/access/route.ts'), /adminCtx/, 'platform-admin access stays adminCtx-gated');
});

test('GAP 5: the unauthenticated knowledge GET route and the legacy agent tool door are gone', () => {
  assert.ok(!existsSync(resolve(OSUI, 'app/api/knowledge/route.ts')), 'bare /api/knowledge route deleted');
  // The legacy `/api/agent/tool` door is deleted: no screen, MCP tool or script called it, it
  // answered with sample values, and it decided as a fixed demo principal instead of the caller.
  // Agents reach every tool through `handleRpc(user, …)`; apps through `/api/apps/[id]/tool`.
  assert.ok(!existsSync(resolve(OSUI, 'app/api/agent/tool/route.ts')), 'the legacy agent tool route is deleted');
  // A5: `app/api/agents/tool` (the Python agent-runtime's callback door) is deleted — the engine
  // runs in-process and calls `handleRpc(user, …)` directly, so there is no second tool door left.
  assert.ok(!existsSync(resolve(OSUI, 'app/api/agents/tool/route.ts')), 'the runtime callback tool route is deleted');
});

test('GAP 6: the governance policies read gates on the policy.view right', () => {
  assert.match(read('app/api/governance/policies/route.ts'), /canViewPolicyPlane/);
});

test('LOCKDOWN 1: /api/query requires a session AND forwards the caller principal (no raw SQL passthrough)', () => {
  const src = read('app/api/query/route.ts');
  assert.match(src, /requireUser/, 'query must gate on a session');
  assert.match(src, /queryRun\(sql, principal, routeFor\(/, 'query must forward the principal to the governed path');
  assert.doesNotMatch(src, /body\.principal/, 'principal must come from the session, never the body');
});

test('LOCKDOWN 2: /api/tables requires a session and scopes show tables to the principal', () => {
  const src = read('app/api/tables/route.ts');
  assert.match(src, /requireUser/);
  assert.match(src, /queryRun\('show tables', principal, routeFor\(/, 'tables must be scoped via the principal');
});

test('LOCKDOWN 3: /api/knowledge/docs gates GET (DLS filter) + POST (session-stamped labels)', () => {
  const src = read('app/api/knowledge/docs/route.ts');
  assert.match(src, /requireUser/, 'both handlers gate on a session');
  assert.match(src, /dlsFilter\(principal\)/, 'GET pushes down the DLS grant filter');
  assert.match(src, /owner: u\.id/, 'POST stamps the owner from the session');
  assert.match(src, /domain: u\.domains\[0\]/, 'POST stamps the domain from the session');
  assert.match(src, /visibility: 'Personal'/, 'POST defaults to Personal visibility');
});

test('LOCKDOWN: /api/data/ask requires a session, scopes context via listAskable, executes ONLY via queryRun(sql, principal)', () => {
  const src = read('app/api/data/ask/route.ts');
  assert.match(src, /requirePrincipal/, 'ask must gate on a session (401 for anon)');
  assert.match(src, /listAskable\(user\)/, 'the LLM context must be the canView-scoped registry list');
  assert.match(src, /queryRun\(sql, principal\)/, 'execution must go through the governed read path');
  assert.match(src, /runAsk\(/, 'generation must pass the validating orchestrator (read-only single SELECT)');
  assert.doesNotMatch(src, /body\.principal/, 'principal must come from the session, never the body');
  assert.doesNotMatch(src, /body\.sql/, 'the client can never supply the SQL — only the question');
  assert.match(src, /trace\(\{/, 'every ask turn is Langfuse-traced');
});

test('LOCKDOWN 4: /api/traces requires a session and scopes to the caller (admin = all)', () => {
  const src = read('app/api/traces/route.ts');
  assert.match(src, /requireUser/);
  assert.match(src, /isAdmin \? raw : raw\.filter/, 'non-admins are filtered to their own traces');
});

test('LOCKDOWN 5: the remaining proxy read routes require a session', () => {
  for (const p of [
    'app/api/gateway/route.ts',
    'app/api/catalog/route.ts',
  ]) {
    assert.match(read(p), /requireUser/, `${p} must require a session`);
  }
  // The chat proxy route was removed as dead code (#125); it must stay gone. A re-added
  // route would also be caught by the every-route session sweep below.
  assert.equal(existsSync(resolve(OSUI, 'app/api/chat/route.ts')), false, 'app/api/chat/route.ts was removed and must not return');
  // catalog scopes its show-tables to the principal too.
  assert.match(read('app/api/catalog/route.ts'), /fromQueryTool\(principal, routeFor\(/);
});

test('LOCKDOWN 6: the governed DATA authz spine fails CLOSED on OPA-unreachable', () => {
  const src = read('core/infra/governed.ts');
  assert.doesNotMatch(src, /return \{ allowed: true, policy: 'opa-unreachable' \}/, 'no hard-coded fail-open');
  assert.match(src, /allowed: config\.opaFailOpen/, 'fail-open is gated behind an explicit flag (default deny)');
});

test('LOCKDOWN 7: sign-in and sign-out do a full-page navigation to bust the router cache', () => {
  assert.match(read('app/(entry)/signin/page.tsx'), /window\.location\.assign\(next\)/, 'sign-in full-page navigates');
  assert.match(read('core/ui/Sidebar.tsx'), /window\.location\.assign\('\/signin'\)/, 'sign-out full-page navigates');
});

// LEAK-FIX: the residual unauthenticated proxy/read GET routes the final review
// found. Each GET must carry its OWN session gate (middleware is fail-open by
// design), and — because the gate throws a 401-tagged error — must fold that
// into a 401 response for anon callers. This is the comprehensive tripwire that
// stops any of them regressing back to anon access before go-live.

// Routes whose GET returns 401 for an anonymous caller (requireUser is enough).
const USER_GATED_GETS = [
  'app/api/agents/route.ts',
  'app/api/status/route.ts',
  'app/api/agents/models/route.ts',
  'app/api/agents/tool-catalog/route.ts',
];

test('LEAK-FIX 1: /api/policy GET is ADMIN-only (full grants matrix + all principal emails)', () => {
  const src = read('app/api/policy/route.ts');
  assert.match(src, /await requireAdmin\(\)/, 'policy GET must call requireAdmin');
  // The gate must run before any OPA fetch / data assembly.
  const gateAt = src.indexOf('requireAdmin');
  const fetchAt = src.indexOf("opaGetData('grants'"); // the OPA adapter read of the grants document
  assert.ok(gateAt > -1 && gateAt < fetchAt, 'requireAdmin must gate BEFORE reading grants');
  // The thrown 401/403 is surfaced (errorResponse preserves the tagged status).
  assert.match(src, /errorResponse|status.*40[13]/, 'policy GET returns the tagged auth status for anon/non-admin');
});

for (const p of USER_GATED_GETS) {
  test(`LEAK-FIX: ${p} GET requires a session and returns 401 for anon`, () => {
    const src = read(p);
    assert.match(src, /await requireUser\(\)/, `${p} GET must call requireUser`);
    // The auth error is folded into a response with the tagged status (?? 401),
    // so an anonymous caller gets 401 rather than an unguarded 200 payload.
    assert.match(src, /status\?: number \}\)\.status \?\? 401/, `${p} GET must return 401 for anon`);
  });
}


test('ROLE-PERMS: the role-permissions API is admin-only on both verbs', () => {
  const src = read('app/api/platform-admin/roles/route.ts');
  // adminCtx() is the authoritative admin gate (401 anon / 403 non-admin).
  assert.match(src, /adminCtx\(\)/, 'GET/PATCH must pass through adminCtx');
  // The mutating verb recompiles OPA grants for the affected role's users.
  assert.match(src, /compileRoleToGrants/, 'PATCH must recompile OPA grants on change');
  assert.match(src, /audit\(/, 'PATCH must audit the capability change');
});

// ---------------------------------------------------------------------------
// Platform-group page gates (sidebar tab → server enforces the same rule).
// ---------------------------------------------------------------------------

test('PLATFORM-GATE 1: /components has a server-side admin layout', () => {
  const src = read('app/(govern)/components/layout.tsx');
  assert.match(src, /currentUser/, 'app/(govern)/components/layout.tsx must call currentUser');
  assert.match(src, /role !== 'admin'/, 'app/(govern)/components/layout.tsx must gate non-admins');
});


test('PLATFORM-GATE 3: /about is open to all roles (moved from Admin group to Entry for transparency)', () => {
  // About / Licenses (open-source component list) is purely informational.
  // It was moved from the dissolved Admin group to the Entry group — all roles
  // can now read it. The server still calls currentUser() for future personalisation.
  const src = read('app/(entry)/about/page.tsx');
  assert.match(src, /currentUser/, 'app/(entry)/about/page.tsx must still call currentUser');
  assert.doesNotMatch(src, /role !== 'admin'/, "app/(entry)/about/page.tsx must NOT gate non-admins (all-roles accessible)");
});

test('PLATFORM-GATE 4: the 13-tab nav and the one admin menu declare the right gates', () => {
  const src = read('core/kernel/tabs.ts');
  const sections = read('tabs/admin/lib/sections.ts');

  // Platform (/platform, labelled 'Admin' until 2026-10-30) is builder-visible: the page
  // itself fail-closes, filtering the section list down to what the viewer's role may reach.
  assert.match(src, /label: 'Platform'[^}]*minRole: 'builder'/s,
    "Tab 'Platform' must declare minRole: 'builder' (page fail-closes for non-admins)");
  // Governance + Monitoring are builder+ (builders approve promotions).
  for (const label of ['Governance', 'Monitoring']) {
    assert.match(src, new RegExp(`label: '${label}'[^}]*minRole: 'builder'`, 's'),
      `Tab "${label}" must declare minRole: 'builder'`);
  }

  // ONE admin menu: these are sections, never sidebar tabs. A second nav is how the
  // two menus drifted before (the strip had 13 entries, the tile grid 11).
  for (const label of ['Components', 'LLM Gateway', 'MCP', 'About / Licenses', 'Console', 'Terminal', 'Query']) {
    assert.doesNotMatch(src, new RegExp(`label: '${label.replace('/', '\\/')}'`),
      `"${label}" must not be a sidebar tab — it belongs to tabs/admin/lib/sections.ts`);
  }
  // Components & System is no longer its own Platform section: it merges into Overview.
  // Its content merged into Overview & Health, whose gate is now per-TAB (see
  // PLATFORM-GATE 5), not per-route. Overview must stay 'builder' — it is the only Platform
  // surface a builder can see, so the merge must not adopt Components' stricter role.
  assert.doesNotMatch(sections, /id: 'components'/,
    'Components & System merged into Overview; it is not a separate Platform section');
  assert.match(sections, /id: 'overview'[^}]*minRole: 'builder'/s,
    "the Overview section must stay minRole: 'builder' (the only builder-visible Platform surface)");
  // The renamed labels are the live ones.
  assert.doesNotMatch(src, /label: 'Policies & Approvals'/, 'Policies & Approvals was renamed to Governance');
  assert.doesNotMatch(src, /label: 'Metrics'/, 'Metrics was renamed to KPIs');
});

test('PLATFORM-GATE 5: one route with tabs gates per TAB, because the route no longer can', () => {
  // Task 7 (2026-10-30) collapsed the six Platform sections onto /platform?section=<id>.
  // The old layout gate allowed ANY non-admin at exactly `/platform` and bounced them out of
  // deeper paths — which protected the sections only while each WAS a deeper path. This is
  // the tripwire for the gate that replaced it. (The behavioural proofs are unit tests in
  // tabs/admin/lib/sections.test.ts; the page is a .tsx the harness cannot import, so here we
  // read the source — the same technique the rest of this file uses.)
  const page = read('app/(govern)/platform/page.tsx');
  assert.match(page, /visibleSections\(role\)/, 'the strip must come from the tested fail-closed filter');
  assert.match(page, /resolveSection\(/, 'a deep link must go through the tested resolver');
  assert.match(page, /loading \? null : user\?\.role \?\? null/,
    'while /api/auth/me is in flight the role must count as null, so no tab can flash');
  assert.doesNotMatch(page, /ADMIN_GROUP_ORDER/,
    'the grouped tile grid must not come back — one navigation system, not two');

  // Every admin-only tab re-checks its own floor and keeps its hooks (so its fetches) behind it.
  for (const f of ['DomainsAdmin', 'TenantSettings', 'UsersAccess', 'ModelsProviders', 'BackupsRestore']) {
    const src = read(`tabs/admin/ui/${f}.tsx`);
    assert.match(src, /roleAtLeast\(role, sectionMinRole\('[a-z]+'\)\)/, `${f} must re-check its section floor`);
    assert.match(src, /if \(loading \|\| role === null/, `${f} must fail closed while the role is unresolved`);
  }

  // The merged tab is builder-READABLE with admin-only ACTIONS: a builder gets the
  // BuilderOverview branch, and the cockpit/component body (every fetch and every toggle)
  // sits behind OVERVIEW_ACTION_MIN_ROLE.
  const overview = read('tabs/admin/ui/OverviewHealth.tsx');
  assert.match(overview, /OVERVIEW_ACTION_MIN_ROLE/, 'the action floor must be the tested constant');
  assert.match(overview, /return <BuilderOverview \/>/, 'a non-admin must get the builder branch');
  assert.match(overview, /return <AdminOverviewHealth \/>/, 'the admin body must be a separate component');
});

test('RUN PATH: the agent RUN route derives a real default task, never "Test invocation"', () => {
  const src = read('app/api/agents/systems/[id]/run/route.ts');
  // The run path must fall back to a purpose-derived default, not the literal probe string.
  assert.match(src, /defaultRunTask\(view\.system\)/, 'an empty run prompt falls back to defaultRunTask');
  assert.doesNotMatch(src, /:\s*'Test invocation'/, 'the RUN path no longer defaults to "Test invocation"');
});

// ---------------------------------------------------------------------------
// WRAPPER SWEEP (route-wrapper migration): every api route is guarded by an
// inline gate OR by `withRoute` (which runs the gate internally) OR is one of a
// small, EXPLICIT set of intentionally-unauthenticated routes (each with its own
// non-session gate: an OS bearer token, a runtime token, or a public auth/health
// endpoint). This is the fail-open tripwire for the whole `app/api` tree — it
// stops any NEW or MIGRATED route from shipping with no guard at all, and it
// proves `withRoute` counts as a guard so batches 2-3 can migrate onto it.

// Intentionally unauthenticated (documented). Each is NOT a session route:
//   • auth/*         — the sign-in / sign-out / recover / verify endpoints themselves
//   • health         — liveness probe (no data)
//   • branding       — the brand in force (name, flags, colours; never SVG or tenant data): the sign-in page
//                      shows it before anyone signs in (configurable branding, docs/ops/branding.md)
//   • mcp, mcp/[tab] — gated by an OS-issued per-user Bearer token (not the cookie)
//   • cube/models    — cluster-internal model-sync sidecar (governed tiers only; see its docstring)
//   • agents/scheduled-run — gated by the shared service Bearer token (runtimeTokenOk)
//   • git/authenticate, git/receive — gated by an OS personal access token (a git client and a
//     git hook have no session cookie); see the notes on each entry below
const UNAUTHENTICATED_BY_DESIGN = new Set([
  'app/api/health/route.ts',
  'app/api/branding/route.ts',
  'app/api/auth/verify/route.ts',
  'app/api/auth/logout/route.ts',
  'app/api/auth/recover/route.ts',
  'app/api/auth/login/route.ts',
  'app/api/mcp/route.ts',
  'app/api/mcp/[tab]/route.ts',
  'app/api/agents/scheduled-run/route.ts',
  // WP-11: OPA's own bundle-service and status calls. The caller is the OPA server, not a person:
  // each route checks the shared service Bearer (`opaBearerOk`, OPA's `credentials.bearer`), and
  // the status POST is additionally an OPA decision (`opa_status_report`).
  'app/api/opa/bundles/os-data.tar.gz/route.ts',
  'app/api/opa/bundles/os-grants.tar.gz/route.ts',
  'app/api/opa/status/route.ts',
  // WP-15: the Dagster run-grant start/finish calls. The caller is a Dagster pod, not a person:
  // each request carries the pod's projected ServiceAccount token (audience os-ui), which the
  // Kubernetes API verifies (TokenReview), and only the configured ServiceAccount is accepted
  // (app/api/runtime/run-grants/_handlers.ts). Off (404) unless OS_DAGSTER_RUN_GRANTS.
  'app/api/runtime/run-grants/[id]/start/route.ts',
  'app/api/runtime/run-grants/[id]/finish/route.ts',
  // The scheduled Drive sync pass: the caller is the Dagster run pod's ServiceAccount (TokenReview), then OPA `files_sync_run`.
  'app/api/runtime/files-sync/route.ts',
  // Stream E, the engineer's door: both carry their OWN authentication, which is an OS personal
  // access token rather than the session cookie, because the caller is a git client or the repo's
  // own pre-receive hook — neither has a session.
  //   • git/authenticate — the ingress sub-request; it IS the authenticator (401 + WWW-Authenticate
  //     on no / unknown / revoked / expired token, 404 for a domain the principal is not in).
  //   • git/receive     — the receive hook; gated by the shared service Bearer when configured AND
  //     by re-resolving the pusher's forwarded token through `authenticateGitRequest`.
  'app/api/git/authenticate/route.ts',
  'app/api/git/receive/route.ts',
  // WP-56: the restore drill's live repository inventory — service-only, gated by the shared
  // runtime Bearer (runtimeTokenOk, fail-closed on the dev placeholder); no user path at all.
  'app/api/git/backup-inventory/route.ts',
  // App Builder E (spec section 8): the app identity token's two machine endpoints. Neither has a session caller:
  //   • auth/app-token — the app SERVER exchanges a one-time code; gated by that code (60 s, single use, PKCE S256
  //     verifier, the exact redirect URI), then the live user record, the user's consent and OPA `app_token_issue`.
  //   • auth/app-jwks  — the public halves of the signing keys (nothing secret, like any JWKS).
  // Both answer app_builder_disabled while the App Builder is off.
  'app/api/auth/app-token/route.ts',
  'app/api/auth/app-jwks/route.ts',
]);

function allApiRoutes(): string[] {
  const api = resolve(OSUI, 'app/api');
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name === 'route.ts') out.push(relative(OSUI, full));
    }
  };
  walk(api);
  return out;
}

test('WRAPPER SWEEP: every api route is guarded (inline gate OR withRoute) — or a known unauthenticated exception', () => {
  const ungated: string[] = [];
  for (const p of allApiRoutes()) {
    if (UNAUTHENTICATED_BY_DESIGN.has(p)) continue;
    if (!isGuarded(read(p))) ungated.push(p);
  }
  assert.deepEqual(
    ungated,
    [],
    `these routes carry no session gate and are not a declared exception:\n${ungated.join('\n')}`,
  );
});

test('WRAPPER SWEEP is STRICT: a route with NEITHER an inline gate NOR withRoute fails the guard predicate', () => {
  // A synthetic ungated handler (parse + respond, no gate of any kind) must NOT
  // be recognised as guarded — this proves the predicate did not go fail-open.
  const ungatedSrc = `
    import { NextResponse } from 'next/server';
    export async function GET(req: Request) {
      const body = await req.json().catch(() => ({}));
      return NextResponse.json({ ok: true, body });
    }`;
  assert.equal(isGuarded(ungatedSrc), false, 'an ungated route must not pass the guard predicate');
  // And each accepted pattern IS recognised (inline gates + the wrapper, generics or not).
  for (const guarded of [
    'const x = await requireUser();',
    'await requireAdmin();',
    'const u = await requirePrincipal();',
    'const ctx = await adminCtx();',
    'export const GET = withRoute(async ({ user }) => NextResponse.json({}));',
    'export const POST = withRoute<{ id: string }>(async ({ user, params }) => NextResponse.json({}));',
  ]) {
    assert.equal(isGuarded(guarded), true, `must recognise as guarded: ${guarded}`);
  }
});
