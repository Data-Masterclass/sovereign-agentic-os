/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    Every door that runs a dataset publish answers a missing / unreadable source with the coded 409 / 403
 * USER STORY: As a domain admin approving a promotion whose source table the catalog lost, I read "the gold table of
 *             this dataset is missing — rebuild it" in my language from the Governance inbox, the Data tab and the
 *             agent approvals door alike — never an English summary under a 502.
 * ARCHITECTURE:
 *   - Drives the REAL routes (`app/api/governance/approvals`, `app/api/data/datasets/[id]/promote`,
 *     `app/api/agent/approvals`, `app/api/data/datasets/[id]/gold-join` repair mode) over the REAL dataset store,
 *     approval queue and effect seam. Only the session gates and the server-only publisher
 *     (`@tabs/data/lib/publish-server`) are module mocks; the publisher answers what the pure publish returns when its
 *     pre-flight finds the source missing / denied (proven in table-presence.test.ts).
 */
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

globalThis.fetch = (() => Promise.reject(new Error('offline-stub'))) as typeof fetch;

type Caller = { id: string; name: string; domains: string[]; allDomains: string[]; activeDomain: null; role: string };
let CALLER: Caller = { id: 'dora', name: 'Dora', domains: ['sales'], allDomains: ['sales'], activeDomain: null, role: 'domain_admin' };
mock.module('@tabs/data/lib/server', { namedExports: { requirePrincipal: async () => CALLER } });
mock.module('@core/kernel/auth', { namedExports: { requireUser: async () => CALLER, currentUser: async () => CALLER } });

const MISSING = {
  ok: false as const,
  fqn: 'iceberg.sales.gold_orders',
  error: 'The gold table of this dataset is missing in the catalog. Rebuild the gold layer to restore it.',
  code: 'data.tableMissing',
  params: { layer: 'gold' },
};
const DENIED = {
  ok: false as const,
  fqn: 'iceberg.sales.gold_orders',
  error: "You don't have read access to the gold table of this dataset. Ask its owner or a domain admin for access.",
  code: 'data.tableAccessDenied',
  params: { layer: 'gold' },
};
let OUTCOME: typeof MISSING | typeof DENIED = MISSING;
const publishCalls: string[] = [];
const { publishRefusalError } = await import('@tabs/data/lib/publish');
mock.module('@tabs/data/lib/publish-server', {
  namedExports: {
    publishPromotionLive: async (req: { datasetId: string }) => { publishCalls.push(req.datasetId); return OUTCOME; },
    rematerializeDomainTableLive: async () => OUTCOME,
    publishRefusalError,
  },
});

const store = await import('@tabs/data/lib/store');
const approvals = await import('@core/policy/approvals');
const governanceRoute = await import('../../../app/api/governance/approvals/route.ts');
const promoteRoute = await import('../../../app/api/data/datasets/[id]/promote/route.ts');
const agentRoute = await import('../../../app/api/agent/approvals/route.ts');
const goldJoinRoute = await import('../../../app/api/data/datasets/[id]/gold-join/route.ts');

const amir = { id: 'amir', domains: ['sales'], role: 'creator' as const };

beforeEach(() => {
  store.__resetStore();
  approvals.__resetApprovals();
  publishCalls.length = 0;
  OUTCOME = MISSING;
  CALLER = { id: 'dora', name: 'Dora', domains: ['sales'], allDomains: ['sales'], activeDomain: null, role: 'domain_admin' };
});

/** A documented, gold-built dataset owned by `owner` (Silver + Gold, ready to promote). */
function ready(owner: { id: string; domains: string[]; role: 'creator' | 'builder' | 'domain_admin' | 'admin' } = amir) {
  const d = store.createDataset(owner, { name: 'Orders' });
  store.buildVersion(d.id, owner, 'bronze', { quality: 'passing', artifact: 'b' });
  store.buildVersion(d.id, owner, 'silver', { quality: 'passing', artifact: 's' });
  store.buildVersion(d.id, owner, 'gold', { quality: 'passing', artifact: 'g' });
  store.setDocs(d.id, owner, { description: 'Sales orders.', columns: [{ name: 'order_id', description: 'Key.' }] });
  return d;
}

function json(url: string, body: unknown): Request {
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function filePromotion(datasetId: string) {
  const req = store.requestPromotion(datasetId, amir, { visibility: 'domain' });
  return approvals.enqueue({
    kind: 'dataset_promote',
    title: 'Promote "Orders"',
    detail: 'test',
    agent: 'amir',
    domain: 'sales',
    requestedBy: 'amir',
    tool: 'data_promote',
    payload: req as unknown as Record<string, unknown>,
    approverRole: 'domain_admin',
    scope: 'domain',
  });
}

test('Governance inbox: a missing source answers 409 with the coded envelope, the request stays pending', async () => {
  const d = ready();
  const a = filePromotion(d.id);
  const res = await governanceRoute.POST(json('http://os.local/api/governance/approvals', { id: a.id, decision: 'approve' }));
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, 'data.tableMissing');
  assert.deepEqual(body.params, { layer: 'gold' });
  assert.equal(body.error, MISSING.error);
  assert.equal(approvals.getApproval(a.id)?.status, 'pending');
  // The recorded effect keeps the code, so the card renders it in the reader's language.
  assert.equal(approvals.getApproval(a.id)?.effect?.publish?.code, 'data.tableMissing');
  assert.equal(publishCalls.length, 1);
});

test('Governance inbox: an unreadable source answers 403 with its own code', async () => {
  OUTCOME = DENIED;
  const a = filePromotion(ready().id);
  const res = await governanceRoute.POST(json('http://os.local/api/governance/approvals', { id: a.id, decision: 'approve' }));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'data.tableAccessDenied');
});

test('Data tab promote (owner-approver one-shot): 409 / 403 with the coded envelope', async () => {
  const owner = { id: 'dora', domains: ['sales'], role: 'domain_admin' as const };
  const d = ready(owner);
  const res = await promoteRoute.POST(json(`http://os.local/api/data/datasets/${d.id}/promote`, {}), { params: Promise.resolve({ id: d.id }) } as never);
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, 'data.tableMissing');
  assert.equal(body.error, MISSING.error);

  store.__resetStore();
  approvals.__resetApprovals();
  OUTCOME = DENIED;
  const d2 = ready(owner);
  const res2 = await promoteRoute.POST(json(`http://os.local/api/data/datasets/${d2.id}/promote`, {}), { params: Promise.resolve({ id: d2.id }) } as never);
  assert.equal(res2.status, 403);
  assert.equal((await res2.json()).code, 'data.tableAccessDenied');
});

test('agent approvals door: 409 / 403 with the coded envelope', async () => {
  const a = filePromotion(ready().id);
  const res = await agentRoute.POST(json('http://os.local/api/agent/approvals', { id: a.id, decision: 'approve' }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'data.tableMissing');

  OUTCOME = DENIED;
  const res2 = await agentRoute.POST(json('http://os.local/api/agent/approvals', { id: a.id, decision: 'approve' }));
  assert.equal(res2.status, 403);
  assert.equal((await res2.json()).code, 'data.tableAccessDenied');
});

test('gold-join repair (re-materialize): 409 with the coded envelope for a missing source', async () => {
  const d = ready();
  // A promoted dataset (the repair mode refuses an un-promoted one before the publisher runs).
  store.applyApprovedPromotion(store.requestPromotion(d.id, amir, { visibility: 'domain' }), { id: 'dora', domains: ['sales'], role: 'domain_admin' });
  const res = await goldJoinRoute.POST(json(`http://os.local/api/data/datasets/${d.id}/gold-join`, { rematerializeOnly: true }), { params: Promise.resolve({ id: d.id }) } as never);
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, 'data.tableMissing');
  assert.equal(body.domainTable.state, 'stale');
  assert.equal(body.domainTable.code, 'data.tableMissing');
});
