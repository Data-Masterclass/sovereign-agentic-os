/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:      MCP carries the configured product name in its human-facing text only
 * USER STORY:   As a user connecting Claude to "Acme Data Cloud" I see Acme as the server title and in its
 *               orientation; my existing clients keep working because the ids never change.
 * ARCHITECTURE: Fixture branding directory → core/kernel/branding.ts. Checks `initialize` (serverInfo.title,
 *               instructions) and the 401 realm header (ASCII-safe for a non-ASCII name).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CurrentUser } from '@core/kernel/auth';
import { handleRpc, type JsonRpcResponse } from '@core/mcp/server';
import { mcpUnauthorized } from '@core/mcp/http';
import { __setBrandingDirForTests } from '@core/kernel/branding';

const creator: CurrentUser = { id: 'dan', name: 'Dan', domains: ['sales'], role: 'creator' };
const dir = mkdtempSync(join(tmpdir(), 'os-branding-mcp-'));
after(() => { __setBrandingDirForTests(null); rmSync(dir, { recursive: true, force: true }); });

async function init(): Promise<{ serverInfo: { name: string; title: string }; instructions: string }> {
  const res = (await handleRpc(creator, { jsonrpc: '2.0', id: 1, method: 'initialize' })) as JsonRpcResponse;
  return (res as { result: { serverInfo: { name: string; title: string }; instructions: string } }).result;
}

test('default: the built-in title, instructions and realm', async () => {
  __setBrandingDirForTests(join(tmpdir(), 'os-branding-none-mcp-4d1e'));
  const r = await init();
  assert.equal(r.serverInfo.title, 'Sovereign Agentic OS');
  assert.match(r.instructions, /SOVEREIGN AGENTIC OS/);
  assert.match(mcpUnauthorized().headers.get('www-authenticate') ?? '', /^Bearer realm="Sovereign Agentic OS MCP"/);
});

test('custom: title + instructions carry the name; serverInfo.name and tool names stay fixed; realm is ASCII', async () => {
  writeFileSync(join(dir, 'branding.json'), JSON.stringify({ productName: 'Müller Datenwerk' }));
  __setBrandingDirForTests(dir);
  const r = await init();
  assert.equal(r.serverInfo.name, 'sovereign-agentic-os');
  assert.equal(r.serverInfo.title, 'Müller Datenwerk');
  assert.match(r.instructions, /You are connected to Müller Datenwerk/);
  assert.doesNotMatch(r.instructions, /SOVEREIGN AGENTIC OS/);
  assert.match(r.instructions, /whoami/, 'tool names are ids, not brand text');
  const header = mcpUnauthorized().headers.get('www-authenticate') ?? '';
  assert.match(header, /^Bearer realm="Muller Datenwerk MCP"/);
});
