/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    The server's source pre-flight refuses rather than guesses when the engine is unreachable
 * USER STORY: As an operator of a real deployment, a publish whose source cannot be checked (query-tool down) is
 *             refused with ENGINE_UNAVAILABLE and nothing is copied — only the offline teaching flow proceeds.
 * ARCHITECTURE:
 *   - The REAL `probeSourceLive` with the live clients as a module mock (reachability + the probe), switching
 *     `OS_OFFLINE_MOCK` between `refuse` and `allow`.
 */
import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

let reachable = false;
const probed: string[] = [];
mock.module('@tabs/data/lib/build/live-clients', {
  namedExports: {
    queryToolReachable: async () => reachable,
    probeSourcePresence: async (fqn: string) => { probed.push(fqn); return { state: 'missing', fqn }; },
    realTrino: () => ({ tableQueryable: async () => true }),
  },
});
mock.module('@tabs/data/lib/build/server', { namedExports: { buildStage: async () => ({ ok: true, rows: [], skipped: [], mode: 'live' }) } });

const { probeSourceLive } = await import('./publish-server.ts');
const { isOfflineMockRefused } = await import('@core/kernel/offline-mock');

const SRC = 'iceberg.personal_amir.gold_orders_abc';
const bea = { principal: 'bea', uid: 'bea', domains: ['sales'], role: 'builder' as const };
const saved = process.env.OS_OFFLINE_MOCK;
afterEach(() => { if (saved === undefined) delete process.env.OS_OFFLINE_MOCK; else process.env.OS_OFFLINE_MOCK = saved; reachable = false; probed.length = 0; });

test('engine unreachable on a real deployment ⇒ the offline-mock refusal, nothing probed', async () => {
  process.env.OS_OFFLINE_MOCK = 'refuse';
  await assert.rejects(probeSourceLive(SRC, bea, 'personal_amir'), (e: unknown) => {
    assert.ok(isOfflineMockRefused(e));
    assert.match((e as Error).message, /Cannot check the source table .*Nothing was copied/);
    return true;
  });
  assert.equal(probed.length, 0);
});

test('engine unreachable in the offline teaching flow ⇒ proceeds (its mock build answers)', async () => {
  process.env.OS_OFFLINE_MOCK = 'allow';
  assert.deepEqual(await probeSourceLive(SRC, bea, 'personal_amir'), { state: 'present' });
});

test('engine reachable ⇒ the real probe answers, whatever the offline-mock switch says', async () => {
  reachable = true;
  process.env.OS_OFFLINE_MOCK = 'allow';
  assert.deepEqual(await probeSourceLive(SRC, bea, 'personal_amir'), { state: 'missing', fqn: SRC });
  assert.deepEqual(probed, [SRC]);
});
