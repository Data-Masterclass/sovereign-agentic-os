/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * AREA:       admin / tests
 * FEATURE:    The stack status probes only services that exist.
 * USER STORY: As an admin I never see a component reported as timing out that is not part of the stack.
 * ARCHITECTURE:
 *   The Settings / Home stack status probes only services that exist. Pilot feedback (Nov 2026):
 * "Agent core (Timeout)" — the probe still hit `sample-agent:8000`, a Service the engine rebuild
 * removed (agents run inside os-ui). Negative twin: the real platform services are still probed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeServices } from '@tabs/admin/lib/services';

async function probedUrls(): Promise<{ urls: string[]; labels: string[] }> {
  const urls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => {
    urls.push(String(u));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const s = await probeServices();
    return { urls, labels: s.services.map((x) => x.label) };
  } finally {
    globalThis.fetch = real;
  }
}

test('no probe targets the removed sample-agent Service ("Agent core")', async () => {
  const { urls, labels } = await probedUrls();
  assert.equal(urls.some((u) => u.includes('sample-agent')), false, urls.join(', '));
  assert.equal(labels.includes('Agent core'), false);
});

test('NEGATIVE TWIN — the services that do exist are still probed', async () => {
  const { labels } = await probedUrls();
  for (const l of ['Lakehouse', 'Retrieval', 'Gateway', 'Policy', 'Orchestration', 'Observability']) assert.ok(labels.includes(l), l);
});
