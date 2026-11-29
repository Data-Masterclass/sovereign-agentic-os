/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    Missing layer tables are detected and reported as a coded "rebuild" — never as a raw Trino error
 * USER STORY: As a data owner whose catalog lost a table I get "the gold table of this dataset is missing —
 *             rebuild it" in my language, a publish that never runs its copy, and "no access" kept apart from
 *             "missing" and from an engine fault.
 * ARCHITECTURE:
 *   - The classifier is fed the error strings the real query-tool passes through verbatim (the dev incident
 *     of 2026-11-29: `TrinoUserError(type=USER_ERROR, name=SCHEMA_NOT_FOUND, …)`).
 *   - The publish is driven with injected fakes (the pattern publish.test.ts uses): a `missing` source must
 *     leave the build runner — and so the policy push, the schema DDL and the CTAS — uncalled.
 *   - The MCP mapping goes through the real `structuredError`; the catalogs through `assertServerEnglish`.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { errorBodyOf } from '@core/kernel/server-message';
import { assertServerEnglish, serverText } from '@core/testing/server-message';
import {
  classifyTableError,
  layerOfFqn,
  layerStatesFrom,
  presenceRefusal,
  probeTablePresence,
  rebuildActionFor,
  refusalForError,
  tableMissingError,
  laneLayerStatesWith,
  viewRefusalForError,
  withDeadline,
  DOMAIN_COPY_MISSING_CODE,
  TABLE_DENIED_CODE,
  TABLE_MISSING_CODE,
  type TablePresence,
} from '@tabs/data/lib/table-presence';
import {
  __resetStore,
  buildVersion,
  createDataset,
  getDataset,
  requestPromotion,
  setDocs,
  type Principal,
  type PromotionRequest,
} from '@tabs/data/lib/store';
import { publishApprovedPromotion, publishRefusalError, rematerializeDomainTable, type PublishDeps } from '@tabs/data/lib/publish';
import type { DataBuildReport } from '@tabs/data/lib/build/orchestrate';

const LANE = 'iceberg.personal_nova_admin.gold_northpeak_invoices_abc123';
const DOMAIN = 'iceberg.platform.gold_northpeak_invoices';

// The exact shapes the dev incident produced (query-tool passes the Trino client error through verbatim).
const SCHEMA_MISSING =
  'TrinoUserError(type=USER_ERROR, name=SCHEMA_NOT_FOUND, message="line 1:83: Schema \'personal_nova_admin\' does not exist", query_id=20261129_101500_00012_abcde)';
const DOMAIN_SCHEMA_MISSING =
  'TrinoUserError(type=USER_ERROR, name=SCHEMA_NOT_FOUND, message="line 1:15: Schema \'platform\' does not exist", query_id=20261129_101501_00013_abcde)';
const TABLE_MISSING =
  `TrinoUserError(type=USER_ERROR, name=TABLE_NOT_FOUND, message="line 1:15: Table '${LANE}' does not exist", query_id=q1)`;
const DENIED =
  `TrinoUserError(type=USER_ERROR, name=PERMISSION_DENIED, message="Access Denied: Cannot select from table ${LANE}", query_id=q2)`;
const OTHER_TABLE =
  "TrinoUserError(type=USER_ERROR, name=TABLE_NOT_FOUND, message=\"line 1:15: Table 'iceberg.sales.orders' does not exist\", query_id=q3)";

test('missing: SCHEMA_NOT_FOUND / TABLE_NOT_FOUND on the probed FQN', () => {
  assert.equal(classifyTableError(new Error(SCHEMA_MISSING), LANE), 'missing');
  assert.equal(classifyTableError(new Error(DOMAIN_SCHEMA_MISSING), DOMAIN), 'missing');
  assert.equal(classifyTableError(new Error(TABLE_MISSING), LANE), 'missing');
  // Quoted / mixed-case identifiers still name the same object.
  assert.equal(classifyTableError(new Error(TABLE_MISSING), LANE.replace('gold_', '"GOLD_').concat('"')), 'missing');
});

test('denied is never collapsed into missing', () => {
  assert.equal(classifyTableError(new Error(DENIED), LANE), 'denied');
  assert.equal(classifyTableError(new Error('Access Denied: Cannot access catalog iceberg'), LANE), 'denied');
});

test('other errors stay errors: another object, a catalog fault, an unreachable engine', () => {
  assert.equal(classifyTableError(new Error(OTHER_TABLE), LANE), 'error', 'a "does not exist" about ANOTHER table is not this one missing');
  assert.equal(classifyTableError(new Error(DOMAIN_SCHEMA_MISSING), LANE), 'error', 'the wrong schema is not the probed one');
  assert.equal(
    classifyTableError(new Error("TrinoUserError(type=USER_ERROR, name=CATALOG_NOT_FOUND, message=\"Catalog 'iceberg' does not exist\")"), LANE),
    'error',
  );
  assert.equal(classifyTableError(new Error('Could not reach query-tool within 8 s — it may be down'), LANE), 'error');
  assert.equal(classifyTableError(new Error('TrinoUserError(type=USER_ERROR, name=SYNTAX_ERROR, message="x")'), LANE), 'error');
});

test('probeTablePresence runs ONE governed probe of the exact FQN and classifies the outcome', async () => {
  const sqls: string[] = [];
  const present = await probeTablePresence(LANE, async (sql) => { sqls.push(sql); return { rows: [['1']] }; });
  assert.deepEqual(present, { state: 'present' });
  assert.deepEqual(sqls, [`SELECT 1 FROM ${LANE} LIMIT 1`]);

  assert.deepEqual(await probeTablePresence(LANE, async () => { throw new Error(SCHEMA_MISSING); }), { state: 'missing', fqn: LANE });
  const denied = await probeTablePresence(LANE, async () => { throw new Error(DENIED); });
  assert.equal(denied.state, 'denied');
  const down = await probeTablePresence(LANE, async () => { throw new Error('fetch failed'); });
  assert.deepEqual(down, { state: 'error', fqn: LANE, detail: 'fetch failed' });
});

test('the refusals: missing + denied are coded, an engine fault keeps its real message', () => {
  const missing = presenceRefusal({ state: 'missing', fqn: LANE }, 'gold');
  assert.equal(missing?.code, TABLE_MISSING_CODE);
  assert.equal(missing?.error, 'The gold table of this dataset is missing in the catalog. Rebuild the gold layer to restore it.');
  assert.doesNotMatch(missing!.error, /Trino|SCHEMA_NOT_FOUND/);
  assert.equal(presenceRefusal({ state: 'denied', fqn: LANE, detail: DENIED }, 'gold')?.code, TABLE_DENIED_CODE);
  const fault = presenceRefusal({ state: 'error', fqn: LANE, detail: 'fetch failed' }, 'gold');
  assert.equal(fault?.code, undefined);
  assert.match(fault!.error, /fetch failed/);
  assert.equal(presenceRefusal({ state: 'present' }, 'gold'), null);

  // The gold version view's "isn't queryable yet": the raw Trino text is replaced for missing / denied only.
  assert.equal(refusalForError(new Error(DOMAIN_SCHEMA_MISSING), DOMAIN, 'gold')?.code, TABLE_MISSING_CODE);
  assert.equal(refusalForError(new Error(DENIED), LANE, 'gold')?.code, TABLE_DENIED_CODE);
  assert.equal(refusalForError(new Error('fetch failed'), LANE, 'gold'), null);
});

test('i18n: every coded message renders the exact English and exists in all seven languages', () => {
  for (const layer of ['bronze', 'silver', 'gold'] as const) {
    assertServerEnglish(presenceRefusal({ state: 'missing', fqn: LANE }, layer)!);
    assertServerEnglish(presenceRefusal({ state: 'denied', fqn: LANE, detail: '' }, layer)!);
    assertServerEnglish(errorBodyOf(tableMissingError(layer, LANE)));
  }
  // The layer word is the language's own, never the English one.
  assert.match(serverText(TABLE_MISSING_CODE, { layer: 'silver' }, 'de'), /Silber-Tabelle/);
  assert.match(serverText(TABLE_MISSING_CODE, { layer: 'gold' }, 'fr'), /table or /);
  // Informal address (du / tu / tú …): the rebuild instruction.
  assert.match(serverText(TABLE_MISSING_CODE, { layer: 'gold' }, 'de'), /Baue /);
  assert.match(serverText(TABLE_MISSING_CODE, { layer: 'gold' }, 'es'), /Reconstruye /);
});

test('layer helpers: layerOfFqn, read-time states and the rebuild door', () => {
  assert.equal(layerOfFqn(LANE), 'gold');
  assert.equal(layerOfFqn('iceberg.personal_a.silver_x_1'), 'silver');
  assert.equal(layerOfFqn('iceberg.sales.orders'), null);
  const states = layerStatesFrom({ bronze: { state: 'present' }, gold: { state: 'missing', fqn: LANE } });
  assert.deepEqual(states, { bronze: 'present', gold: 'missing' });
  const versions = { bronze: { built: true, passThrough: false }, silver: { built: true, passThrough: true }, gold: { built: true, passThrough: false } };
  assert.equal(rebuildActionFor(versions, 'silver'), 'passThrough', 'a pass-through layer re-runs the existing pass-through commit');
  assert.equal(rebuildActionFor(versions, 'gold'), 'editor', 'an authored layer opens its builder');
  assert.equal(rebuildActionFor({ ...versions, bronze: { built: true, passThrough: true } }, 'bronze'), 'editor', 'bronze needs its source');
});

// ── The publish never issues its CTAS over a missing source ──

const amir: Principal = { id: 'amir', domains: ['sales'], role: 'creator' };
const bea: Principal = { id: 'bea', domains: ['sales'], role: 'builder' };

beforeEach(() => __resetStore());

function ready(): { id: string; req: PromotionRequest } {
  const d = createDataset(amir, { name: 'Orders' });
  buildVersion(d.id, amir, 'bronze', { quality: 'passing', artifact: 'b' });
  buildVersion(d.id, amir, 'silver', { quality: 'passing', artifact: 's' });
  buildVersion(d.id, amir, 'gold', { quality: 'passing', artifact: 'g' });
  setDocs(d.id, amir, { description: 'Sales orders.', columns: [{ name: 'order_id', description: 'Key.' }] });
  return { id: d.id, req: requestPromotion(d.id, amir, { visibility: 'domain' }) };
}

function deps(presence: TablePresence) {
  const builds: string[] = [];
  const probes: { fqn: string; principal: string; releaseSchema: string }[] = [];
  const ok: DataBuildReport & { mode: string } = { ok: true, rows: [{ tool: 'dbt-trino', applied: true, verified: true, status: 'ok', detail: 'ok' }], skipped: [], mode: 'live' };
  const d: PublishDeps = {
    async buildPromote(_dataset, _principal, write) { builds.push(write.transformSql); return ok; },
    async verifyDomainTable() { return true; },
    async probeSource(fqn, identity, releaseSchema) {
      probes.push({ fqn, principal: identity.principal, releaseSchema });
      return presence.state === 'present' ? presence : { ...presence, fqn } as TablePresence;
    },
  };
  return { d, builds, probes };
}

test('promote: a MISSING source issues NO CTAS, leaves the tier unchanged and returns the coded refusal', async () => {
  const { id, req } = ready();
  const f = deps({ state: 'missing', fqn: '' });
  const out = await publishApprovedPromotion(req, bea, f.d);
  assert.equal(out.ok, false);
  assert.equal(f.builds.length, 0, 'the promote build (policy push, schema DDL, CTAS) never ran');
  assert.equal(out.ok === false && out.code, TABLE_MISSING_CODE);
  assert.deepEqual(out.ok === false && out.params, { layer: 'gold' });
  assert.doesNotMatch(out.ok === false ? out.error : '', /Trino|SCHEMA_NOT_FOUND/);
  assert.equal(getDataset(id, amir).tier, 'dataset', 'tier unchanged');
  // The probe ran AS the approver, on the owner's lane table, inside the owner-schema release.
  assert.equal(f.probes.length, 1);
  assert.match(f.probes[0].fqn, /^iceberg\.personal_amir\.gold_orders_[a-z0-9]+$/);
  assert.equal(f.probes[0].principal, 'bea');
  assert.equal(f.probes[0].releaseSchema, 'personal_amir');
});

test('promote: DENIED and an engine ERROR also stop before the CTAS — each reported as itself', async () => {
  const denied = deps({ state: 'denied', fqn: '', detail: 'Access Denied' });
  const out1 = await publishApprovedPromotion(ready().req, bea, denied.d);
  assert.equal(denied.builds.length, 0);
  assert.equal(out1.ok === false && out1.code, TABLE_DENIED_CODE);

  __resetStore();
  const down = deps({ state: 'error', fqn: '', detail: 'fetch failed' });
  const out2 = await publishApprovedPromotion(ready().req, bea, down.d);
  assert.equal(down.builds.length, 0);
  assert.equal(out2.ok === false && out2.code, undefined, 'an engine fault is not relabelled as missing');
  assert.match(out2.ok === false ? out2.error : '', /fetch failed/);
});

test('promote: a PRESENT source runs the CTAS as before', async () => {
  const f = deps({ state: 'present' });
  const out = await publishApprovedPromotion(ready().req, bea, f.d);
  assert.equal(out.ok, true);
  assert.equal(f.builds.length, 1);
  assert.match(f.builds[0], /^create or replace table iceberg\.sales\.gold_orders as select \* from iceberg\.personal_amir\.gold_orders_/);
});

test('re-materialize: a MISSING source issues NO CTAS and keeps the coded refusal', async () => {
  const { id, req } = ready();
  await publishApprovedPromotion(req, bea, deps({ state: 'present' }).d);
  const f = deps({ state: 'missing', fqn: '' });
  const out = await rematerializeDomainTable(id, bea, f.d);
  assert.equal(out.ok, false);
  assert.equal(f.builds.length, 0);
  assert.equal(out.ok === false && out.code, TABLE_MISSING_CODE);
});

test('MCP: the refusal maps to a typed {code, reason, hint}, never the raw Trino error', async () => {
  globalThis.fetch = (() => Promise.reject(new Error('offline-stub'))) as typeof fetch;
  const { structuredError } = await import('@core/mcp/server');
  const f = deps({ state: 'missing', fqn: '' });
  const out = await publishApprovedPromotion(ready().req, bea, f.d);
  assert.equal(out.ok, false);
  const err = publishRefusalError(out as Extract<typeof out, { ok: false }>);
  assert.ok(err);
  const typed = structuredError(err);
  assert.equal(typed.code, TABLE_MISSING_CODE);
  assert.equal(typed.reason, 'The gold table of this dataset is missing in the catalog. Rebuild the gold layer to restore it.');
  assert.match(typed.hint, /Rebuild that layer/);

  const deniedTyped = structuredError(publishRefusalError({ error: 'x', code: TABLE_DENIED_CODE, params: { layer: 'gold' } })!);
  assert.equal(deniedTyped.code, TABLE_DENIED_CODE);
  assert.equal(publishRefusalError({ error: 'Physical publish failed' }), null, 'an uncoded failure keeps its own path');
});

// ── Read-time lane state (the detail route) ──

function personal(over: Record<string, unknown> = {}) {
  return {
    id: 'ds_1', owner: 'amir', tier: 'dataset',
    versions: {
      bronze: { built: true, updatedAt: 't1' },
      silver: { built: false, updatedAt: null },
      gold: { built: true, updatedAt: 't2' },
    },
    ...over,
  } as Parameters<typeof laneLayerStatesWith>[0];
}

function laneDeps(over: Partial<Parameters<typeof laneLayerStatesWith>[3]> = {}) {
  const probes: string[][] = [];
  return {
    probes,
    deps: {
      reachable: async () => true,
      probe: async (fqns: Record<string, string>) => {
        probes.push(Object.keys(fqns));
        return { bronze: { state: 'present' }, gold: { state: 'missing', fqn: fqns.gold } } as never;
      },
      cache: new Map(),
      ...over,
    } as Parameters<typeof laneLayerStatesWith>[3],
  };
}
const fqnOf = (l: string) => `iceberg.personal_amir.${l}_orders_1`;

test('lane state: the owner of a personal dataset gets each BUILT layer classified', async () => {
  const f = laneDeps();
  assert.deepEqual(await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, f.deps), { bronze: 'present', gold: 'missing' });
  assert.deepEqual(f.probes, [['bronze', 'gold']], 'only built layers are probed');
});

test('lane state: {} for a non-owner, a governed dataset, a connected dataset — nothing probed', async () => {
  for (const [d, who] of [
    [personal(), 'kenji'],
    [personal({ tier: 'asset' }), 'amir'],
    [personal({ connected: { mode: 'live' } }), 'amir'],
  ] as const) {
    const f = laneDeps();
    assert.deepEqual(await laneLayerStatesWith(d, { id: who }, fqnOf, f.deps), {});
    assert.equal(f.probes.length, 0);
  }
});

test('lane state: an unreachable engine or a probe past the deadline is UNKNOWN ({}), never missing', async () => {
  const down = laneDeps({ reachable: async () => false });
  assert.deepEqual(await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, down.deps), {});
  assert.equal(down.probes.length, 0);

  const slow = laneDeps({ probe: () => new Promise(() => {}), deadlineMs: 20 });
  const t0 = Date.now();
  assert.deepEqual(await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, slow.deps), {});
  assert.ok(Date.now() - t0 < 1000, 'the wait is bounded by the deadline');
});

test('lane state: answers are cached per dataset + layer + updatedAt for the TTL; an error is never cached', async () => {
  let t = 1000;
  const f = laneDeps({ now: () => t, ttlMs: 100 });
  await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, f.deps);
  await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, f.deps);
  assert.equal(f.probes.length, 1, 'a second open within the TTL reuses the answer');
  t += 200;
  await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, f.deps);
  assert.equal(f.probes.length, 2, 'expired ⇒ probed again');
  // A rebuild changes updatedAt ⇒ a new key ⇒ probed again at once.
  await laneLayerStatesWith(personal({ versions: { bronze: { built: true, updatedAt: 't1' }, silver: { built: false, updatedAt: null }, gold: { built: true, updatedAt: 't3' } } }), { id: 'amir' }, fqnOf, f.deps);
  assert.deepEqual(f.probes.at(-1), ['gold']);

  const errs = laneDeps({ probe: async (fqns: Record<string, string>) => ({ gold: { state: 'error', fqn: fqns.gold, detail: 'x' } }) as never });
  await laneLayerStatesWith(personal(), { id: 'amir' }, fqnOf, errs.deps);
  assert.equal(errs.deps.cache.has('ds_1:gold:t2'), false);
});

test('withDeadline: the value when in time, the fallback when late', async () => {
  assert.equal(await withDeadline(Promise.resolve(1), 50, 0), 1);
  assert.equal(await withDeadline(new Promise<number>(() => {}), 10, 0), 0);
});

// ── The version view's coded reason (profile route) ──

test('profile reason: personal lane missing ⇒ rebuild; governed domain copy missing ⇒ re-materialize; connected ⇒ engine text', () => {
  const lane = viewRefusalForError(new Error(SCHEMA_MISSING), LANE, 'gold', { tier: 'dataset' });
  assert.equal(lane?.code, TABLE_MISSING_CODE);
  assert.equal(lane?.target, 'lane');

  const domain = viewRefusalForError(new Error(DOMAIN_SCHEMA_MISSING), DOMAIN, 'gold', { tier: 'asset' });
  assert.equal(domain?.code, DOMAIN_COPY_MISSING_CODE);
  assert.equal(domain?.target, 'domain');
  assert.equal(domain?.error, 'The shared domain copy of the gold table of this dataset is missing in the catalog. Re-materialize it to restore it.');
  assertServerEnglish(domain!);

  assert.equal(viewRefusalForError(new Error(DENIED), LANE, 'gold', { tier: 'dataset' })?.code, TABLE_DENIED_CODE);
  assert.equal(viewRefusalForError(new Error(SCHEMA_MISSING), LANE, 'gold', { tier: 'asset', connected: { mode: 'live' } }), null);
  assert.equal(viewRefusalForError(new Error('fetch failed'), LANE, 'gold', { tier: 'dataset' }), null);
});

test('i18n: Czech uses gender-neutral wording', () => {
  assert.doesNotMatch(serverText(TABLE_MISSING_CODE, { layer: 'gold' }, 'cs'), /obnovil|obnovila/);
});

