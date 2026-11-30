/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      Configurable branding — the pure model (validation, SVG sanitiser, contrast, shades, CSS)
 * USER STORY:   As an operator I set my product name, logo and colours in the Helm values and get a safe,
 *               legible result; with nothing set the OS looks exactly as it always did.
 * ARCHITECTURE: Unit tests of core/kernel/branding-model.ts. Malicious SVG fixtures are inline strings.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRAND_LIMITS,
  DEFAULT_BRAND,
  applyTenantOverride,
  asciiSafe,
  brandCss,
  buildBrand,
  contrastRatio,
  ensureContrast,
  sanitizeSvg,
  validateBrandingConfig,
} from '@core/kernel/branding-model';

const SAFE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#123456"/></svg>';

test('defaults: an empty config gives the built-in brand and NO CSS override (zero visual change)', () => {
  const { config, warnings } = validateBrandingConfig({});
  assert.deepEqual(warnings, []);
  const brand = buildBrand(config, { logo: null, favicon: null });
  assert.deepEqual(brand, DEFAULT_BRAND);
  assert.equal(brand.productName, 'Sovereign Agentic OS');
  assert.equal(brand.custom, false);
  assert.equal(brandCss(brand).css, '');
});

test('validation: a bad hex colour is dropped with a warning, a good one kept', () => {
  const { config, warnings } = validateBrandingConfig({
    productName: 'Acme Data Cloud',
    colors: { primary: { light: '#1d4ed8', dark: 'blue' }, accent: { light: '#12345' } },
  });
  assert.equal(config.productName, 'Acme Data Cloud');
  assert.equal(config.colors?.primary?.light, '#1d4ed8');
  assert.equal(config.colors?.primary?.dark, undefined);
  assert.equal(config.colors?.accent?.light, undefined);
  assert.equal(warnings.length, 2);
  assert.match(warnings.join(' '), /colors\.primary\.dark/);
});

test('validation: over-long strings are refused (default kept), non-objects give the defaults', () => {
  const long = 'x'.repeat(BRAND_LIMITS.productName + 1);
  const { config, warnings } = validateBrandingConfig({ productName: long, tagline: 42 });
  assert.equal(config.productName, undefined);
  assert.equal(config.tagline, undefined);
  assert.equal(warnings.length, 2);
  assert.deepEqual(validateBrandingConfig('nope').config, {});
  assert.deepEqual(validateBrandingConfig(null).config, {});
});

test('a custom name makes the brand custom; shortName falls back to the product name', () => {
  const brand = buildBrand({ productName: 'Acme Data Cloud' }, { logo: null, favicon: null });
  assert.equal(brand.custom, true);
  assert.equal(brand.productName, 'Acme Data Cloud');
  assert.equal(brand.shortName, 'Acme Data Cloud');
  assert.equal(brand.tagline, '', 'the vendor tagline is not shown under a custom name');
});

test('sanitizeSvg accepts a plain SVG', () => {
  const r = sanitizeSvg(SAFE_SVG);
  assert.equal(r.ok, true);
});

const MALICIOUS: Array<[string, string]> = [
  ['script element', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
  ['SCRIPT upper case', '<svg xmlns="http://www.w3.org/2000/svg"><SCRIPT>alert(1)</SCRIPT></svg>'],
  ['onload handler', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'],
  ['onclick with spaces', '<svg xmlns="http://www.w3.org/2000/svg"><rect onclick = "x()"/></svg>'],
  ['javascript: href', '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>'],
  ['javascript: entity-obfuscated', '<svg xmlns="http://www.w3.org/2000/svg"><a href="jav&#x61;script:alert(1)"><rect/></a></svg>'],
  ['foreignObject', '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject></svg>'],
  ['external xlink:href', '<svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="https://evil.example/x.png"/></svg>'],
  ['external href', '<svg xmlns="http://www.w3.org/2000/svg"><use href="//evil.example/s.svg#a"/></svg>'],
  ['external css url()', '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(https://evil.example/a)"/></svg>'],
  ['css @import', '<svg xmlns="http://www.w3.org/2000/svg"><style>@import "https://evil.example/a.css";</style></svg>'],
  ['entity declaration', '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"></svg>'],
  ['not an svg', '<html><body>hi</body></html>'],
  ['iframe', '<svg xmlns="http://www.w3.org/2000/svg"><iframe src="x"/></svg>'],
  // Verifier of #428: namespace tricks and CSS escapes.
  ['script under a custom prefix bound to the SVG namespace', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>'],
  ['XHTML-namespaced script', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script></svg>'],
  ['XHTML-namespaced iframe', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:iframe src="https://evil.example"/></svg>'],
  ['a foreign default namespace', '<svg xmlns="http://www.w3.org/1999/xhtml"><rect/></svg>'],
  ['svg: prefix bound to another namespace', '<svg:svg xmlns:svg="http://www.w3.org/1999/xhtml"><svg:rect/></svg:svg>'],
  ['CSS-escaped url()', '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{fill:u\\72l(http://evil.example/a)}</style><rect/></svg>'],
  ['image-set() with an external target', '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:image-set(&quot;http://evil.example/a.png&quot; 1x)"/></svg>'],
  ['image-set() in a style element', '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{background:image-set("http://evil.example/a.png" 1x)}</style><rect/></svg>'],
  ['a link element (not on the allowlist)', '<svg xmlns="http://www.w3.org/2000/svg"><a href="#x"><rect/></a></svg>'],
  ['an image element', '<svg xmlns="http://www.w3.org/2000/svg"><image href="#x"/></svg>'],
  ['feImage', '<svg xmlns="http://www.w3.org/2000/svg"><filter id="f"><feImage href="#x"/></filter></svg>'],
  ['animation (set)', '<svg xmlns="http://www.w3.org/2000/svg"><rect><set attributeName="fill" to="red"/></rect></svg>'],
];

test('sanitizeSvg accepts svg:-prefixed SVG, XLink fragments, gradients and filters', () => {
  const ok = [
    '<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:rect width="1" height="1"/></svg:svg>',
    '<?xml version="1.0" encoding="UTF-8"?><!-- logo --><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><radialGradient id="r"><stop offset="0"/></radialGradient><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><g filter="url(#f)"><circle r="3" fill="url(#r)"/><use xlink:href="#r"/></g><text>A</text></svg>',
  ];
  for (const svg of ok) assert.equal(sanitizeSvg(svg).ok, true, svg);
});
for (const [name, svg] of MALICIOUS) {
  test(`sanitizeSvg rejects: ${name}`, () => {
    const r = sanitizeSvg(svg);
    assert.equal(r.ok, false, `${name} must be rejected`);
  });
}

test('sanitizeSvg rejects an oversize file and keeps internal #fragment references', () => {
  const big = `<svg xmlns="http://www.w3.org/2000/svg"><!--${'a'.repeat(BRAND_LIMITS.svgBytes)}--></svg>`;
  assert.equal(sanitizeSvg(big).ok, false);
  const frag = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use xlink:href="#g"/></svg>';
  assert.equal(sanitizeSvg(frag).ok, true);
});

test('contrastRatio matches WCAG reference values', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#ffffff') * 100) / 100, 21);
  assert.equal(Math.round(contrastRatio('#ffffff', '#ffffff') * 100) / 100, 1);
  // #777777 on white is the classic 4.48:1 just-fail.
  assert.ok(contrastRatio('#777777', '#ffffff') < 4.5);
});

test('ensureContrast darkens (light bg) or lightens (dark bg) until the ratio passes', () => {
  const onWhite = ensureContrast('#ffd84d', '#ffffff', 4.5);
  assert.ok(contrastRatio(onWhite.color, '#ffffff') >= 4.5);
  assert.equal(onWhite.adjusted, true);
  const onDark = ensureContrast('#1d1d6b', '#0c0b0d', 4.5);
  assert.ok(contrastRatio(onDark.color, '#0c0b0d') >= 4.5);
  const already = ensureContrast('#000000', '#ffffff', 4.5);
  assert.equal(already.adjusted, false);
});

test('brandCss derives every gold/teal token from the primary + accent and keeps text legible', () => {
  const brand = buildBrand(
    { productName: 'Acme', colors: { primary: { light: '#ffd84d' }, accent: { light: '#7c3aed', dark: '#a78bfa' } } },
    { logo: null, favicon: null },
  );
  const { css, warnings } = brandCss(brand);
  for (const token of ['--gold:', '--gold-light:', '--gold-deep:', '--gold-text:', '--gold-soft:', '--gold-line:', '--teal:', '--teal-dim:', '--on-gold:', '--on-gold-ink:']) {
    assert.ok(css.includes(token), `missing ${token}`);
  }
  assert.match(css, /:root\{/);
  assert.match(css, /\[data-theme='dark'\]\{/);
  assert.match(css, /\.sidebar,\.topbar\{/);
  assert.match(css, /--teal:#a78bfa/);
  // A pale yellow primary cannot be used as text on white: the loader warns and derives a darker shade.
  assert.ok(warnings.some((w) => /contrast/.test(w)));
  const goldText = /:root\{[^}]*--gold-text:(#[0-9a-f]{6})/.exec(css)![1];
  assert.ok(contrastRatio(goldText, '#ffffff') >= 4.5);
});

test('brandCss: a dark primary flips the button text to white (≥ 3:1)', () => {
  const brand = buildBrand({ colors: { primary: { light: '#1e3a8a' } } }, { logo: null, favicon: null });
  const { css } = brandCss(brand);
  const onGold = /--on-gold:(#[0-9a-f]{6})/.exec(css)![1];
  assert.ok(contrastRatio(onGold, '#1e3a8a') >= 3);
});

test('brandCss output cannot break out of the <style> element', () => {
  const brand = buildBrand({ colors: { primary: { light: '#123456' } } }, { logo: null, favicon: null });
  assert.doesNotMatch(brandCss(brand).css, /<|>/);
});

test('tenant override: displayName + accent apply unless locked; legacy defaults count as unset', () => {
  const helm = buildBrand({ productName: 'Acme' }, { logo: null, favicon: null });
  const t = applyTenantOverride(helm, { displayName: 'Acme EU', accent: '#0ea5e9' });
  assert.equal(t.productName, 'Acme EU');
  assert.equal(t.colors.accent.light, '#0ea5e9');
  assert.equal(t.colors.accent.dark, '#0ea5e9');
  const legacy = applyTenantOverride(DEFAULT_BRAND, { displayName: 'Sovereign Agentic OS', accent: '#2aa39b' });
  assert.deepEqual(legacy, DEFAULT_BRAND, 'the stored legacy defaults must not change anything');
  const locked = applyTenantOverride({ ...helm, locked: true }, { displayName: 'Acme EU', accent: '#0ea5e9' });
  assert.equal(locked.productName, 'Acme');
  const bad = applyTenantOverride(helm, { displayName: 'x'.repeat(200), accent: 'red' });
  assert.equal(bad.productName, 'Acme');
  assert.equal(bad.colors.accent.light, null);
});

test('asciiSafe keeps a header value a ByteString', () => {
  assert.equal(asciiSafe('Müller "Data" Cloud — EU'), 'Muller Data Cloud - EU');
});
