/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      Configurable branding — the server loader and the public brand routes
 * USER STORY:   As an operator my mounted branding reaches every page; a broken value or a hostile logo
 *               never takes the OS down and never runs script in a user's browser.
 * ARCHITECTURE: Writes fixture directories (the shape of the os-ui-branding ConfigMap mount) to a temp dir
 *               and points core/kernel/branding.ts at them. Route tests call the real handlers of
 *               app/brand/logo.svg, app/brand/favicon.svg and app/api/branding.
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  __setBrandingDirForTests,
  brandAsset,
  brandingLocked,
  currentBrand,
  currentBrandCss,
  loadBranding,
  publishTenantBranding,
} from '@core/kernel/branding';
import { DEFAULT_BRAND } from '@core/kernel/branding-model';

const { GET: logoGET } = await import('@/app/brand/logo.svg/route');
const { GET: faviconGET } = await import('@/app/brand/favicon.svg/route');
const { GET: brandingGET } = await import('@/app/api/branding/route');

const dirs: string[] = [];
function fixture(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), 'os-branding-'));
  dirs.push(d);
  for (const [k, v] of Object.entries(files)) writeFileSync(join(d, k), v);
  __setBrandingDirForTests(d);
  return d;
}
const realWarn = console.warn;
const warned: string[] = [];
console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(' ')); };
after(() => {
  console.warn = realWarn;
  __setBrandingDirForTests(null);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
beforeEach(() => { warned.length = 0; });

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#1d4ed8"/></svg>';

test('no mount: the built-in brand, no CSS, no warning', () => {
  __setBrandingDirForTests(join(tmpdir(), 'os-branding-does-not-exist-7f3a'));
  assert.deepEqual(currentBrand(), DEFAULT_BRAND);
  assert.equal(currentBrandCss(), '');
  assert.equal(brandAsset('logo'), null);
  assert.deepEqual(warned, []);
});

test('a full mount: name, assets and colours load', () => {
  fixture({
    'branding.json': JSON.stringify({ productName: 'Acme Data Cloud', loginText: 'Welcome to Acme', colors: { primary: { light: '#1d4ed8' } } }),
    'logo.svg': LOGO,
    'favicon.svg': LOGO,
  });
  const b = currentBrand();
  assert.equal(b.productName, 'Acme Data Cloud');
  assert.equal(b.loginText, 'Welcome to Acme');
  assert.equal(b.hasLogo, true);
  assert.equal(b.hasFavicon, true);
  assert.match(currentBrandCss(), /--gold:#1d4ed8/);
});

test('invalid JSON and a hostile logo fall back to defaults with a warning, never a throw', () => {
  fixture({ 'branding.json': '{not json', 'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>' });
  const l = loadBranding();
  assert.deepEqual(l.brand, DEFAULT_BRAND);
  assert.equal(l.logo, null);
  assert.ok(warned.some((w) => /branding\.json unreadable/.test(w)));
  assert.ok(warned.some((w) => /logo\.svg rejected/.test(w)));
});

test('an invalid hex is ignored with a warning; the rest of the config applies', () => {
  fixture({ 'branding.json': JSON.stringify({ productName: 'Acme', colors: { primary: { light: 'red' } } }) });
  assert.equal(currentBrand().productName, 'Acme');
  assert.equal(currentBrandCss(), '');
  assert.ok(warned.some((w) => /colors\.primary\.light/.test(w)));
});

test('tenant override applies; Helm locked ignores it', () => {
  fixture({ 'branding.json': JSON.stringify({ productName: 'Acme' }) });
  publishTenantBranding({ displayName: 'Acme EU', accent: '#0ea5e9', whiteLabel: false } as never);
  assert.equal(currentBrand().productName, 'Acme EU');
  assert.match(currentBrandCss(), /--teal:#0ea5e9/);
  fixture({ 'branding.json': JSON.stringify({ productName: 'Acme', locked: true }) });
  publishTenantBranding({ displayName: 'Acme EU', accent: '#0ea5e9' });
  assert.equal(brandingLocked(), true);
  assert.equal(currentBrand().productName, 'Acme');
  assert.equal(currentBrandCss(), '');
});

test('GET /brand/logo.svg serves the custom logo with a sandbox CSP, nosniff and image/svg+xml', async () => {
  fixture({ 'logo.svg': LOGO });
  const res = await logoGET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await res.text(), LOGO);
});

test('GET /brand/logo.svg without a custom logo redirects to the built-in lotus (/icon.svg)', async () => {
  fixture({});
  const res = await logoGET();
  assert.equal(res.status, 307);
  assert.equal(res.headers.get('location'), '/icon.svg');
});

test('GET /brand/favicon.svg falls back to the custom logo, then to the built-in icon', async () => {
  fixture({ 'logo.svg': LOGO });
  assert.equal(await (await faviconGET()).text(), LOGO);
  fixture({});
  const res = await faviconGET();
  assert.equal(res.status, 307);
  assert.equal(res.headers.get('location'), '/icon.svg');
});

test('GET /api/branding is public, read-only and carries no SVG', async () => {
  fixture({ 'branding.json': JSON.stringify({ productName: 'Acme', locked: true }), 'logo.svg': LOGO });
  const res = await brandingGET();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.productName, 'Acme');
  assert.equal(body.locked, true);
  assert.equal(body.hasLogo, true);
  assert.equal(JSON.stringify(body).includes('<svg'), false);
});
