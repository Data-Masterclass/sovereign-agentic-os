/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      Transactional mail carries the configured brand (name, colour), escaped
 * USER STORY:   As a user of "Acme Data Cloud" my verification mail says Acme, not the upstream name;
 *               as an operator with nothing configured the mail is exactly what it always was.
 * ARCHITECTURE: The default output is pinned byte for byte to fixtures/mailer-default.golden.json (captured
 *               before branding existed). A custom brand comes from a fixture branding directory.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { __setMailTransportForTests, sendNotificationEmail, sendVerificationEmail, type OutgoingMail } from '@core/infra/mailer';
import { __setBrandingDirForTests } from '@core/kernel/branding';

const HERE = dirname(fileURLToPath(import.meta.url));
const dirs: string[] = [];
after(() => {
  __setMailTransportForTests(null);
  __setBrandingDirForTests(null);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function capture(): Promise<OutgoingMail[]> {
  const out: OutgoingMail[] = [];
  __setMailTransportForTests(async (m) => { out.push(m); });
  await sendVerificationEmail('a@b.c', 'https://os.example/verify?t=1&x=<2>');
  await sendNotificationEmail('a@b.c', 'Report <ready>', ['Line one', 'Line <two>']);
  return out;
}

test('no branding: the mail is byte-identical to the pre-branding output', async () => {
  __setBrandingDirForTests(join(tmpdir(), 'os-branding-none-91c2'));
  const golden = JSON.parse(readFileSync(join(HERE, 'fixtures', 'mailer-default.golden.json'), 'utf8'));
  assert.deepEqual(await capture(), golden);
});

test('a custom brand: name in subject, text and wordmark; brand colour on the button; the name is escaped', async () => {
  const d = mkdtempSync(join(tmpdir(), 'os-branding-mail-'));
  dirs.push(d);
  writeFileSync(join(d, 'branding.json'), JSON.stringify({ productName: 'Acme <Data> & "Cloud"', colors: { primary: { light: '#1e3a8a' } } }));
  __setBrandingDirForTests(d);
  const [verify, notify] = await capture();
  assert.equal(verify.subject, 'Verify your email — Acme <Data> & "Cloud"');
  assert.match(verify.text, /^Welcome to Acme <Data> & "Cloud"\./);
  assert.match(verify.text, /— Acme <Data> & "Cloud"$/);
  assert.ok(verify.html.includes('Acme &lt;Data&gt; &amp; &quot;Cloud&quot;'));
  assert.ok(!verify.html.includes('<Data>'), 'the raw name never reaches the HTML');
  assert.ok(!verify.html.includes('Sovereign'), 'the upstream wordmark is replaced');
  assert.ok(!verify.html.includes('#c8a24a'), 'the built-in gold is replaced by the brand colour');
  assert.ok(verify.html.includes('background:#1e3a8a'));
  // A dark primary gets white button text (WCAG ≥ 3:1).
  assert.ok(verify.html.includes('color:#ffffff;text-decoration:none'));
  assert.match(notify.text, /— Acme <Data> & "Cloud"$/);
  assert.ok(notify.html.includes('Acme &lt;Data&gt;'));
});
