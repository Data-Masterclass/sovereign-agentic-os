/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      Tenant settings → branding takes effect (and is refused when Helm locked it)
 * USER STORY:   As a platform admin I rename the product and pick an accent in Tenant settings and the OS
 *               shows it; when the operator locked the brand in Helm, my change is refused, not ignored.
 * ARCHITECTURE: tabs/admin/lib/settings.ts publishes `branding` to core/kernel/branding.ts; Helm values come
 *               from a fixture directory (the ConfigMap mount's shape).
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateSettings, _reset } from '@tabs/admin/lib/settings';
import { __setBrandingDirForTests, currentBrand, currentBrandCss } from '@core/kernel/branding';

const dir = mkdtempSync(join(tmpdir(), 'os-branding-tenant-'));
after(() => { __setBrandingDirForTests(null); rmSync(dir, { recursive: true, force: true }); });

function helm(config: Record<string, unknown>): void {
  writeFileSync(join(dir, 'branding.json'), JSON.stringify(config));
  __setBrandingDirForTests(dir);
  _reset();
}
beforeEach(() => helm({}));

test('the stored legacy defaults change nothing (an upgraded tenant looks exactly as before)', () => {
  assert.equal(currentBrand().productName, 'Sovereign Agentic OS');
  assert.equal(currentBrand().custom, false);
  assert.equal(currentBrandCss(), '');
});

test('an admin rename and accent take effect', () => {
  updateSettings({ branding: { displayName: 'Acme Data Cloud', accent: '#0ea5e9', whiteLabel: false } });
  assert.equal(currentBrand().productName, 'Acme Data Cloud');
  assert.match(currentBrandCss(), /--teal:#0ea5e9/);
});

test('an invalid accent or an over-long name is refused with 400', () => {
  assert.throws(() => updateSettings({ branding: { displayName: 'Acme', accent: 'red', whiteLabel: false } }), (e: Error & { status?: number }) => e.status === 400);
  assert.throws(() => updateSettings({ branding: { displayName: 'x'.repeat(65), accent: '#000000', whiteLabel: false } }), (e: Error & { status?: number }) => e.status === 400);
});

test('Helm locked: the tenant change is refused with 409 and the Helm brand stays', () => {
  helm({ productName: 'Acme', locked: true });
  assert.throws(() => updateSettings({ branding: { displayName: 'Other', accent: '#0ea5e9', whiteLabel: false } }), (e: Error & { status?: number }) => e.status === 409);
  assert.equal(currentBrand().productName, 'Acme');
});
