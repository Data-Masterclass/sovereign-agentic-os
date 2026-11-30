/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      The tenant's brand override reaches doors that render outside the root layout
 * USER STORY:   As a tenant admin who renamed the product, the first mail, the public brand route and the MCP
 *               consent page after an os-ui restart already carry my name — not the Helm default until someone
 *               happens to open a page.
 * ARCHITECTURE: A fresh process holds no tenant override until the settings store hydrates. The store registers
 *               its hydrate with core/kernel/branding.ts; `hydratedBrand()` awaits it. Here a fake hydrator plays
 *               the store (it publishes the stored override when called) and no page is ever rendered.
 */
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { __setBrandingDirForTests, currentBrand, publishTenantBranding, registerBrandHydrator } from '@core/kernel/branding';
import { __setMailTransportForTests, sendNotificationEmail, sendVerificationEmail, type OutgoingMail } from '@core/infra/mailer';

const { GET: brandingGET } = await import('@/app/api/branding/route');
const OSUI = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

let calls = 0;
/** Plays the settings store after a restart: the override exists only once the store has been read. */
function storeAfterRestart(): void {
  calls = 0;
  registerBrandHydrator(async () => {
    calls += 1;
    publishTenantBranding({ displayName: 'Acme EU', accent: '#0ea5e9' });
  });
}
beforeEach(() => {
  __setBrandingDirForTests(join(tmpdir(), 'os-branding-none-hydrate-2a9f')); // also forgets any published override
  storeAfterRestart();
});
after(() => {
  registerBrandHydrator(null); // node --test runs each file in its own process; nothing else sees this
  __setMailTransportForTests(null);
  __setBrandingDirForTests(null);
});

test('a fresh process holds no override until the store is read', () => {
  assert.equal(currentBrand().productName, 'Sovereign Agentic OS');
  assert.equal(calls, 0);
});

test('/api/branding hydrates first: the override shows on the first request after a restart', async () => {
  const body = await (await brandingGET()).json();
  assert.equal(calls, 1);
  assert.equal(body.productName, 'Acme EU');
  assert.equal(body.colors.accent.light, '#0ea5e9');
});

test('the first mail after a restart carries the override (verification and notification)', async () => {
  const sent: OutgoingMail[] = [];
  __setMailTransportForTests(async (m) => { sent.push(m); });
  await sendVerificationEmail('a@b.c', 'https://os.example/v');
  assert.equal(sent[0].subject, 'Verify your email — Acme EU');
  __setBrandingDirForTests(join(tmpdir(), 'os-branding-none-hydrate-2a9f'));
  storeAfterRestart();
  await sendNotificationEmail('a@b.c', 'Report', ['x']);
  assert.match(sent[1].text, /— Acme EU$/);
});

test('a hydrator that throws shows the Helm brand and says so — it never breaks the door', async () => {
  registerBrandHydrator(async () => { throw new Error('store down'); });
  const warned: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(' ')); };
  try {
    const body = await (await brandingGET()).json();
    assert.equal(body.productName, 'Sovereign Agentic OS');
  } finally {
    console.warn = realWarn;
  }
  assert.ok(warned.some((w) => /tenant settings not readable \(store down\)/.test(w)));
});

test('the settings store registers its hydrate, and every layout-less door awaits it', () => {
  const settings = readFileSync(join(OSUI, 'tabs/admin/lib/settings.ts'), 'utf8');
  assert.match(settings, /registerBrandHydrator\(ensureHydrated\)/);
  const oauth = readFileSync(join(OSUI, 'app/(entry)/oauth/authorize/route.ts'), 'utf8');
  assert.equal((oauth.match(/await hydratedBrand\(\)/g) ?? []).length, 2, 'GET and POST of the OAuth page hydrate first');
  assert.match(oauth, /import '@tabs\/admin\/lib\/settings'/);
  const route = readFileSync(join(OSUI, 'app/api/branding/route.ts'), 'utf8');
  assert.match(route, /import '@tabs\/admin\/lib\/settings'/);
  const boot = readFileSync(join(OSUI, 'instrumentation.ts'), 'utf8');
  assert.match(boot, /await import\('@tabs\/admin\/lib\/settings'\)/);
});
