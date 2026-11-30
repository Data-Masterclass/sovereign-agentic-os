/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      Configurable branding — no product name is hard-coded in the translations
 * USER STORY:   As a user of a branded installation every translated sentence names MY product, in every
 *               language; nobody can re-introduce the upstream name into a catalog without CI noticing.
 * ARCHITECTURE: Reads os-ui/messages/<locale>/<namespace>.json. (1) No message contains the upstream product
 *               or vendor name. (2) Every message that names the product carries the ICU placeholder in all
 *               seven locales (the callers pass `product` from useBrand() / currentBrand()).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MESSAGES = resolve(dirname(fileURLToPath(import.meta.url)), '../../messages');
const BRAND_LITERAL = /sovereign\s+agentic|sovereign\s+os\b|data[\s-]?masterclass|datamasterclass/i;

type Leaf = { locale: string; ns: string; key: string; value: string };
function leaves(): Leaf[] {
  const out: Leaf[] = [];
  const walk = (o: unknown, locale: string, ns: string, prefix: string) => {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string') out.push({ locale, ns, key, value: v });
      else if (v && typeof v === 'object') walk(v, locale, ns, key);
    }
  };
  for (const locale of readdirSync(MESSAGES)) {
    for (const file of readdirSync(join(MESSAGES, locale))) {
      walk(JSON.parse(readFileSync(join(MESSAGES, locale, file), 'utf8')), locale, file.replace(/\.json$/, ''), '');
    }
  }
  return out;
}

test('no translation hard-codes the product or vendor name (use {product})', () => {
  const offenders = leaves().filter((l) => BRAND_LITERAL.test(l.value)).map((l) => `${l.locale}/${l.ns}.json ${l.key}: ${l.value.slice(0, 80)}`);
  assert.deepEqual(offenders, [], `brand literal in messages — replace it with the {product} placeholder:\n${offenders.join('\n')}`);
});

const PRODUCT_KEYS: Array<[string, string, string]> = [
  ['settings', 'theme.body', 'product'],
  ['settings', 'appConsent.pageTitle', 'product'],
  ['admin', 'mcpConnect.test', 'product'],
  ['admin', 'mcpConnect.chatgptS2', 'shortName'],
  ['admin', 'mcpApis.sections.official.title', 'product'],
  ['admin', 'encryption.sheet.title', 'product'],
];

test('every product-naming message carries its placeholder in all seven locales', () => {
  const all = leaves();
  const locales = readdirSync(MESSAGES);
  assert.equal(locales.length, 7);
  for (const [ns, key, ph] of PRODUCT_KEYS) {
    for (const locale of locales) {
      const leaf = all.find((l) => l.locale === locale && l.ns === ns && l.key === key);
      assert.ok(leaf, `${locale}/${ns}.json is missing ${key}`);
      assert.ok(leaf.value.includes(`{${ph}}`), `${locale}/${ns}.json ${key} lacks {${ph}}`);
    }
  }
});
