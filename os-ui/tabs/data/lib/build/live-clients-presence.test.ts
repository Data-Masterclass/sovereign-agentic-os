/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    The publish pre-flight probes the source inside the promotion release — pushed before, withdrawn after
 * USER STORY: As an approver who is not the dataset's owner, the check that the owner's lane table still exists runs
 *             as ME, with exactly the read-only release the copy itself gets, and a release that could not be written
 *             is reported as a platform fault — never as "you have no access" or "the table is missing".
 * ARCHITECTURE:
 *   - The REAL `probeSourcePresence` with the OPA publisher (`@core/policy/opa-publish`) and the governed query path
 *     (`@core/infra/governed`) as module mocks that record the ORDER of every call.
 */
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

const calls: string[] = [];
let opaOk = true;
let queryError: Error | null = null;

mock.module('@core/kernel/config', {
  namedExports: { config: { queryToolUrl: 'http://qt.test', opaUrl: 'http://opa.test' } },
});
mock.module('@core/policy/opa-publish', {
  namedExports: {
    publishOpa: async (w: { kind: string; path: string; value?: { reader: string } }) => {
      calls.push(`opa:${w.kind}:${w.path}${w.value ? `:${w.value.reader}` : ''}`);
      return w.kind === 'data' && !opaOk ? { ok: false, status: 500, detail: 'opa down' } : { ok: true, status: 204, detail: '' };
    },
    publishOpaAll: async () => ({ ok: true, status: 204, detail: '' }),
  },
});
mock.module('@core/infra/governed', {
  namedExports: {
    queryRun: async (sql: string, principal: string) => {
      calls.push(`query:${principal}:${sql}`);
      if (queryError) throw queryError;
      return { engine: 'trino', tables: [], columns: ['_c0'], rows: [['1']], rowCount: 1 };
    },
    executeRun: async () => ({ ok: true, rowsAffected: null }),
  },
});

const { probeSourcePresence } = await import('./live-clients.ts');

const SRC = 'iceberg.personal_amir.gold_orders_abc';
const bea = { principal: 'bea', uid: 'bea', domains: ['sales'], role: 'builder' as const };

beforeEach(() => { calls.length = 0; opaOk = true; queryError = null; });

test('the release is pushed BEFORE the probe and withdrawn AFTER it, the probe runs as the acting identity', async () => {
  const p = await probeSourcePresence(SRC, bea, 'personal_amir');
  assert.deepEqual(p, { state: 'present' });
  assert.deepEqual(calls, [
    'opa:data:governance/releases/personal_amir:bea',
    `query:bea:SELECT 1 FROM ${SRC} LIMIT 1`,
    'opa:delete:governance/releases/personal_amir',
  ]);
});

test('a missing source is withdrawn too (the release never outlives the probe)', async () => {
  queryError = new Error("TrinoUserError(type=USER_ERROR, name=SCHEMA_NOT_FOUND, message=\"line 1:15: Schema 'personal_amir' does not exist\")");
  const p = await probeSourcePresence(SRC, bea, 'personal_amir');
  assert.equal(p.state, 'missing');
  assert.equal(calls.at(-1), 'opa:delete:governance/releases/personal_amir');
});

test('a release that could not be written is an ERROR (not denied), and nothing is probed', async () => {
  opaOk = false;
  const p = await probeSourcePresence(SRC, bea, 'personal_amir');
  assert.equal(p.state, 'error');
  assert.match(p.state === 'error' ? p.detail : '', /could not be written to OPA \(opa down\)/);
  assert.ok(!calls.some((c) => c.startsWith('query:')), 'no probe without the release');
});

test('no release schema ⇒ no OPA write, just the probe', async () => {
  await probeSourcePresence(SRC, bea, '');
  assert.deepEqual(calls, [`query:bea:SELECT 1 FROM ${SRC} LIMIT 1`]);
});
