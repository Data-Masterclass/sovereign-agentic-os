#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * AREA:       repo tooling
 * FEATURE:    Chart test — configurable branding (`osUI.branding`) renders safely, and not at all by default
 * USER STORY: As an operator I set my product name, logo and colours in the Helm values and os-ui picks them
 *             up from a read-only mount that rolls the pod on change; with nothing set, my install renders
 *             exactly as before; and a bad value fails `helm template`/`install` instead of reaching a user.
 * ARCHITECTURE:
 *   - Renders the chart several times and reads the RENDERED objects:
 *       (1) default values            → no `os-ui-branding` ConfigMap, no `checksum/branding`, no
 *                                       `os-branding` volume or mount on os-ui or os-ui-worker;
 *       (2) name + colours + logo     → the ConfigMap (branding.json parses to exactly the set values; the
 *                                       logo key), the checksum annotation, a READ-ONLY mount at
 *                                       /etc/os-branding on the os-ui container, the projected volume —
 *                                       and still nothing on os-ui-worker;
 *       (3) the same with dataProjectGit off (the pod then has no other volume) → a valid volumes list;
 *       (4) logo.configMapRef         → the operator's key projected as logo.svg;
 *       (5) a changed value           → a different checksum (the pod rolls).
 *   - REFUSALS (values.schema.json + template `fail`): a non-#rrggbb colour, a 65-char productName, a logo
 *     over 64 KB, an unknown key, and svg + configMapRef together must each fail the render.
 *   - Same skip rules as `check-image-allowlist-chart.mjs`: a loud skip without helm or the subchart `.tgz`
 *     files, a hard FAILURE in CI. No dependencies, no YAML parser (the docs are split on `---`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHART = join(repo, 'charts', 'sovereign-agentic-os');
const NAME = 'check-branding-chart';

function helmAvailable() {
  try {
    execFileSync('helm', ['version', '--short'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
function subchartsPresent() {
  const dir = join(CHART, 'charts');
  return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.tgz'));
}
function skip(why) {
  if (process.env.CI) {
    console.error(`${NAME}: ${why} — FAILING because CI is set. Run \`bash scripts/lib/helm-deps.sh\` before the gate; a chart check may not silently skip in CI.`);
    process.exit(1);
  }
  console.log(`${NAME}: ${why} — SKIPPED`);
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), 'branding-chart-'));
function valuesFile(obj) {
  const f = join(tmp, `v${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(f, JSON.stringify(obj));
  return f;
}
function render(values) {
  const args = ['template', 'x', CHART, '--set', 'osUI.worker.enabled=true'];
  if (values) args.push('-f', valuesFile(values));
  return execFileSync('helm', args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function renderFails(values) {
  try {
    render(values);
    return null;
  } catch (e) {
    return String(e.stderr || e.message);
  }
}
function docs(text) {
  return text.split(/^---$/m);
}
function find(text, kind, name) {
  return docs(text).find((d) => new RegExp(`^kind: ${kind}$`, 'm').test(d) && new RegExp(`^metadata:\\n(?:.*\\n)*?  name: ${name}$`, 'm').test(d));
}
/** The os-ui container's block (from `- name: os-ui` to the next container or `volumes:`). */
function osUiContainer(deploy) {
  const start = deploy.indexOf('\n        - name: os-ui\n');
  if (start < 0) return '';
  const rest = deploy.slice(start + 1);
  const end = rest.slice(1).search(/\n {8}- name: |\n {6}volumes:/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

if (!helmAvailable()) skip('helm not on PATH');
if (!subchartsPresent()) skip('no subchart .tgz in charts/sovereign-agentic-os/charts');

const problems = [];
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#1d4ed8"/></svg>';
try {
  // (1) default
  const def = render(null);
  if (find(def, 'ConfigMap', 'os-ui-branding')) problems.push('default: the os-ui-branding ConfigMap renders — it must be absent');
  for (const pod of ['os-ui', 'os-ui-worker']) {
    const d = find(def, 'Deployment', pod);
    if (!d) { problems.push(`default: ${pod} Deployment not rendered`); continue; }
    if (/checksum\/branding|os-branding/.test(d)) problems.push(`default: ${pod} carries branding (annotation/volume/mount) — a default install must be unchanged`);
  }

  // (2) a full brand
  const brand = {
    osUI: {
      branding: {
        productName: 'Acme Data Cloud',
        loginText: 'Welcome to Acme',
        locked: true,
        colors: { primary: { light: '#1d4ed8', dark: '#60a5fa' }, accent: { light: '#7c3aed' } },
        logo: { svg: LOGO },
      },
    },
  };
  const full = render(brand);
  const cm = find(full, 'ConfigMap', 'os-ui-branding');
  if (!cm) problems.push('brand: the os-ui-branding ConfigMap is missing');
  else {
    const raw = cm.match(/^ {2}branding\.json: (.*)$/m)?.[1];
    let json = null;
    try { json = JSON.parse(JSON.parse(raw)); } catch { problems.push(`brand: branding.json is not a JSON string (${raw})`); }
    const want = { productName: 'Acme Data Cloud', loginText: 'Welcome to Acme', locked: true, colors: { primary: { light: '#1d4ed8', dark: '#60a5fa' }, accent: { light: '#7c3aed' } } };
    const sortKeys = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])])) : o);
    if (json && JSON.stringify(sortKeys(json)) !== JSON.stringify(sortKeys(want))) problems.push(`brand: branding.json is ${JSON.stringify(json)}, expected ${JSON.stringify(want)}`);
    if (!/^ {2}logo\.svg: /m.test(cm)) problems.push('brand: logo.svg key missing from the ConfigMap');
    if (/favicon\.svg/.test(cm)) problems.push('brand: favicon.svg rendered although none was set');
  }
  const ui = find(full, 'Deployment', 'os-ui');
  const sum = ui?.match(/checksum\/branding: ([0-9a-f]{64})/)?.[1];
  if (!sum) problems.push('brand: os-ui has no checksum/branding annotation — a change would not roll the pod');
  const c = ui ? osUiContainer(ui) : '';
  if (!/- name: os-branding\n\s+mountPath: \/etc\/os-branding\n\s+readOnly: true/.test(c)) problems.push('brand: the os-ui container lacks the READ-ONLY /etc/os-branding mount');
  if (!/- name: os-branding\n\s+projected:/.test(ui ?? '')) problems.push('brand: the os-branding volume is missing');
  if (/os-branding|checksum\/branding/.test(find(full, 'Deployment', 'os-ui-worker') ?? '')) problems.push('brand: os-ui-worker carries branding — it renders no user-facing text');
  if (/OS_BRANDING|<svg/.test((ui ?? '').replace(/checksum\/branding.*/, ''))) problems.push('brand: SVG or a branding env var leaked into the Deployment');

  // (3) without dataProjectGit the pod has no other volume: the list must still be valid
  const bare = render({ osUI: { ...brand.osUI, dataProjectGit: { enabled: false } } });
  const bareUi = find(bare, 'Deployment', 'os-ui') ?? '';
  if (!/\n {6}volumes:\n {8}- name: os-branding\n/.test(bareUi)) problems.push('dataProjectGit off: the os-ui pod has no valid `volumes:` list holding os-branding');
  if (!/\n {10}volumeMounts:\n {12}- name: os-branding\n/.test(bareUi)) problems.push('dataProjectGit off: the os-ui container has no valid `volumeMounts:` list holding os-branding');

  // (4) logo from an operator ConfigMap
  const ref = render({ osUI: { branding: { productName: 'Acme', logo: { configMapRef: { name: 'acme-logo', key: 'acme.svg' } } } } });
  if (!/- configMap:\n\s+name: "acme-logo"\n\s+items:\n\s+- key: "acme\.svg"\n\s+path: logo\.svg/.test(find(ref, 'Deployment', 'os-ui') ?? '')) {
    problems.push('configMapRef: the operator key is not projected as logo.svg');
  }

  // (5) a change rolls the pod
  const changed = render({ osUI: { branding: { ...brand.osUI.branding, productName: 'Acme Data Cloud EU' } } });
  if (find(changed, 'Deployment', 'os-ui')?.match(/checksum\/branding: ([0-9a-f]{64})/)?.[1] === sum) problems.push('checksum: unchanged after a value change');

  // refusals
  const refusals = [
    ['a colour that is not #rrggbb', { osUI: { branding: { colors: { primary: { light: 'blue' } } } } }],
    ['a 3-digit hex colour', { osUI: { branding: { colors: { accent: { dark: '#abc' } } } } }],
    ['a 65-character productName', { osUI: { branding: { productName: 'x'.repeat(65) } } }],
    ['a logo over 64 KB', { osUI: { branding: { logo: { svg: `<svg>${'a'.repeat(65537)}</svg>` } } } }],
    ['an unknown branding key', { osUI: { branding: { logoUrl: 'https://example.com/x.svg' } } }],
    ['svg and configMapRef together', { osUI: { branding: { logo: { svg: LOGO, configMapRef: { name: 'a', key: 'b' } } } } }],
  ];
  for (const [what, values] of refusals) {
    if (renderFails(values) === null) problems.push(`refusal: ${what} rendered — it must fail`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`${NAME} FAILED:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`${NAME}: ok — nothing renders by default; a brand renders the ConfigMap, a checksum and a read-only mount on os-ui only; bad values fail the render`);
