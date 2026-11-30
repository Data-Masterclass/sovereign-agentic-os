/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOOLS,
  resolveTool,
  pathAccess,
  isPublicPath,
  roleAllowed,
  rewriteCsp,
  rewriteLocation,
  rewriteSetCookie,
  buildUpstreamHeaders,
  transformResponseHeaders,
  proxy,
  type Tool,
} from '@core/infra/tool-proxy';

const USER = { id: 'alice', name: 'Alice', domains: ['sales'], role: 'builder' as const };

function fakeTool(over: Partial<Tool>): Tool {
  return {
    key: 'x',
    title: 'X',
    upstream: 'http://x:9000',
    protocol: 'http',
    frame: 'strip',
    basePath: '/tools/x',
    minRole: 'creator',
    embeddable: true,
    sso: { mode: 'none' },
    ...over,
  };
}

/* ------------------------------------------------------------- registry + gate */

test('registry keys are self-consistent (key + basePath)', () => {
  for (const [key, t] of Object.entries(TOOLS)) {
    assert.equal(t.key, key);
    assert.equal(t.basePath, `/tools/${key}`);
    // An empty upstream is allowed: the console then reports "not set up on this install"
    // (Dagster's read-only webserver when DAGSTER_READONLY_URL is unset).
    assert.ok(t.upstream === '' || t.upstream.startsWith('http'), `${key} upstream is an http URL or empty`);
  }
  assert.ok(TOOLS.mlflow, 'mlflow (pilot) is registered');
  assert.equal(resolveTool('mlflow')?.key, 'mlflow');
  assert.equal(resolveTool('does-not-exist'), undefined);
});

test('langfuse + litellm are registered with the right gate + SSO mode', () => {
  // Langfuse: session-SSO, admin-only (the embedded console shows every trace).
  assert.equal(TOOLS.langfuse.sso.mode, 'session');
  assert.equal(TOOLS.langfuse.minRole, 'admin');
  assert.equal(TOOLS.langfuse.embeddable, true);
  // LiteLLM: read-only Model Hub for everyone; NO credential injected.
  assert.equal(TOOLS.litellm.sso.mode, 'none');
  assert.equal(TOOLS.litellm.minRole, 'creator');
  assert.equal(roleAllowed('creator', TOOLS.litellm.minRole), true);
  assert.equal(roleAllowed('builder', TOOLS.langfuse.minRole), false, 'non-admin cannot open embedded Langfuse');
});

test('own-tab policy: root-absolute-asset SPAs + WS tools carry ownTab; verified embeds do not', () => {
  // These consoles CANNOT render behind /tools/<key>: their SPAs load
  // root-absolute assets (/_next/*, /static/*) that collide with os-ui's own
  // routes (verified live: Langfuse/Dagster chunk requests 404 on the OS
  // origin), or they need WebSockets (JupyterHub). Each must carry the Tier-2
  // own-tab metadata so the ToolWindow shows the card, never a blank iframe.
  for (const key of ['langfuse', 'jupyterhub']) {
    const t = TOOLS[key];
    assert.ok(t.ownTab, `${key} carries ownTab`);
    assert.ok(t.ownTab!.reason.length > 0, `${key} ownTab.reason is honest, not empty`);
    assert.equal(typeof t.ownTab!.consoleUrl, 'string', `${key} ownTab.consoleUrl is a string (may be '')`);
  }
  // The verified-working embeds stay in the frame. Dagster joined them once its webserver ran
  // with `--path-prefix /tools/dagster` (its chunks then load under the prefix).
  for (const key of ['mlflow', 'litellm', 'dagster']) {
    assert.equal(TOOLS[key].ownTab, undefined, `${key} stays iframe-embedded`);
  }
});

test('role gate: minRole is enforced by rank, not equality', () => {
  // participant < creator < builder < admin
  assert.equal(roleAllowed('creator', 'creator'), true);
  assert.equal(roleAllowed('admin', 'builder'), true); // higher role passes a lower bar
  assert.equal(roleAllowed('creator', 'builder'), false); // lower role blocked
  assert.equal(roleAllowed('builder', 'builder'), true);
  // A builder-gated tool (OpenSearch) denies a creator but allows a builder.
  assert.equal(roleAllowed('creator', TOOLS.opensearch.minRole), false);
  assert.equal(roleAllowed('builder', TOOLS.opensearch.minRole), true);
  // MLflow is a Science-tab launcher; a creator must be able to open it. Regression guard for the role gate.
  assert.equal(TOOLS.mlflow.minRole, 'creator');
  assert.equal(roleAllowed('creator', TOOLS.mlflow.minRole), true);
});

/* --------------------------------------------------------------- CSP / frame */

test('rewriteCsp strips any existing frame-ancestors and pins it to self', () => {
  const out = rewriteCsp("default-src 'self'; frame-ancestors https://evil.example; script-src 'self'");
  assert.ok(!/https:\/\/evil\.example/.test(out), 'upstream frame-ancestors removed');
  assert.equal((out.match(/frame-ancestors/g) ?? []).length, 1, 'exactly one frame-ancestors');
  assert.ok(/frame-ancestors 'self'/.test(out));
  assert.ok(/default-src 'self'/.test(out), 'other directives preserved');
});

test('rewriteCsp adds frame-ancestors self even when none was present', () => {
  assert.ok(/frame-ancestors 'self'/.test(rewriteCsp("default-src 'self'")));
});

test('transformResponseHeaders removes X-Frame-Options and rewrites CSP', () => {
  const upstream = new Headers();
  upstream.set('x-frame-options', 'DENY');
  upstream.set('content-security-policy', "frame-ancestors 'none'");
  upstream.set('content-type', 'text/html');
  const out = transformResponseHeaders({
    headers: upstream,
    tool: fakeTool({}),
    upstreamOrigin: 'http://x:9000',
    proto: 'https',
    host: 'os.agentic.datamasterclass.com',
  });
  assert.equal(out.get('x-frame-options'), null, 'x-frame-options dropped');
  assert.ok(/frame-ancestors 'self'/.test(out.get('content-security-policy') ?? ''));
  assert.ok(!/'none'/.test(out.get('content-security-policy') ?? ''));
  assert.equal(out.get('content-type'), 'text/html', 'unrelated headers preserved');
});

/* ------------------------------------------------------------ location cookie */

test('rewriteLocation prefixes absolute-upstream and root-relative redirects', () => {
  const bp = '/tools/mlflow';
  const origin = 'http://mlflow:5000';
  assert.equal(rewriteLocation('http://mlflow:5000/#/experiments', origin, bp), '/tools/mlflow/#/experiments');
  assert.equal(rewriteLocation('/ajax-api/2.0/mlflow/runs', origin, bp), '/tools/mlflow/ajax-api/2.0/mlflow/runs');
  // already-prefixed is left alone (no double prefix)
  assert.equal(rewriteLocation('/tools/mlflow/foo', origin, bp), '/tools/mlflow/foo');
  // an external redirect is untouched
  assert.equal(rewriteLocation('https://accounts.google.com/o', origin, bp), 'https://accounts.google.com/o');
});

test('rewriteLocation: an absolute redirect from an upstream MOUNTED under the prefix is not prefixed twice', () => {
  const bp = '/tools/dagster';
  const origin = 'http://agentic-os-dagster-webserver-read-only:80';
  // Dagster/LiteLLM (upstreamRootPath = basePath) redirect to <origin>/tools/<key>/…
  assert.equal(rewriteLocation(`${origin}/tools/dagster/runs`, origin, bp, bp), '/tools/dagster/runs');
  assert.equal(rewriteLocation(`${origin}/tools/dagster`, origin, bp, bp), '/tools/dagster');
  // Negative twin: without a root path the old behaviour is unchanged.
  assert.equal(rewriteLocation(`${origin}/runs`, origin, bp), '/tools/dagster/runs');
  // A path that merely STARTS with the same letters is not the root path.
  assert.equal(rewriteLocation(`${origin}/tools/dagsterx`, origin, bp, bp), '/tools/dagster/tools/dagsterx');
});

test('transformResponseHeaders strips the upstream root path from an absolute Location', () => {
  const tool = fakeTool({ key: 'd', basePath: '/tools/d', upstream: 'http://d:80', upstreamRootPath: '/tools/d' });
  const out = transformResponseHeaders({ headers: new Headers({ location: 'http://d:80/tools/d/x' }), tool, upstreamOrigin: 'http://d:80', proto: 'https', host: 'os' });
  assert.equal(out.get('location'), '/tools/d/x');
});

test('rewriteSetCookie moves Path into the tool prefix and drops Domain', () => {
  assert.equal(
    rewriteSetCookie('session=abc; Path=/; HttpOnly; Secure', '/tools/langfuse'),
    'session=abc; Path=/tools/langfuse/; HttpOnly; Secure',
  );
  assert.equal(
    rewriteSetCookie('csrf=z; Path=/api; SameSite=Lax', '/tools/langfuse'),
    'csrf=z; Path=/tools/langfuse/api; SameSite=Lax',
  );
  // Domain is stripped so the cookie stays host-only on the OS origin.
  assert.ok(!/Domain=/i.test(rewriteSetCookie('a=b; Path=/; Domain=mlflow', '/tools/mlflow')));
  // no Path present → one is added scoped to the tool
  assert.ok(/Path=\/tools\/x\//.test(rewriteSetCookie('a=b; HttpOnly', '/tools/x')));
});

/* ------------------------------------------------------------ SSO injection */

test('header SSO injects identity + mapped role, plus the forwarded chain', () => {
  const tool = fakeTool({
    key: 'langfuse',
    basePath: '/tools/langfuse',
    sso: {
      mode: 'header',
      roleMap: { admin: 'Admin', builder: 'Alpha', 'creator': 'Gamma' },
    },
  });
  const h = buildUpstreamHeaders({
    tool,
    user: USER,
    incoming: new Headers({ cookie: 'soa_session=deadbeef; langfuse_session=keep' }),
    proto: 'https',
    host: 'os.agentic.datamasterclass.com',
  });
  assert.equal(h.get('x-forwarded-user'), 'alice');
  assert.equal(h.get('x-forwarded-preferred-username'), 'alice');
  assert.equal(h.get('x-forwarded-roles'), 'Alpha'); // builder → Alpha
  assert.equal(h.get('x-forwarded-proto'), 'https');
  assert.equal(h.get('x-forwarded-prefix'), '/tools/langfuse');
  assert.equal(h.get('x-forwarded-host'), 'os.agentic.datamasterclass.com');
  // the OS session cookie is NOT forwarded upstream; the tool's own cookie is.
  assert.ok(!/soa_session/.test(h.get('cookie') ?? ''));
  assert.ok(/langfuse_session=keep/.test(h.get('cookie') ?? ''));
  assert.equal(h.get('host'), null, 'inbound Host is dropped');
});

test('header SSO honours a tool-specific user header alias', () => {
  const tool = fakeTool({ key: 'langfuse', sso: { mode: 'header', userHeader: 'X-WEBAUTH-USER' } });
  const h = buildUpstreamHeaders({
    tool,
    user: USER,
    incoming: new Headers(),
    proto: 'https',
    host: 'os',
  });
  assert.equal(h.get('x-webauth-user'), 'alice');
  assert.equal(h.get('x-forwarded-user'), 'alice'); // canonical also set
});

test('basic SSO injects a server-side credential and NO identity headers', () => {
  const tool = fakeTool({ sso: { mode: 'basic', basic: { user: 'svc', pass: 's3cret' } } });
  const h = buildUpstreamHeaders({ tool, user: USER, incoming: new Headers(), proto: 'https', host: 'os' });
  assert.equal(h.get('authorization'), 'Basic ' + Buffer.from('svc:s3cret').toString('base64'));
  assert.equal(h.get('x-forwarded-user'), null, 'no per-user identity leaked in basic mode');
});

test('none SSO injects neither credentials nor identity, only the forwarded chain', () => {
  const tool = fakeTool({ sso: { mode: 'none' } });
  const h = buildUpstreamHeaders({ tool, user: USER, incoming: new Headers(), proto: 'https', host: 'os' });
  assert.equal(h.get('authorization'), null);
  assert.equal(h.get('x-forwarded-user'), null);
  assert.equal(h.get('x-forwarded-prefix'), '/tools/x');
});

/* ------------------------------------------------------------ proxy() e2e */

test('proxy() streams the upstream body and applies every header transform', async () => {
  const tool = fakeTool({ key: 'mlflow', basePath: '/tools/mlflow', upstream: 'http://mlflow:5000' });
  let sawUrl = '';
  let sawUserHeader: string | null = 'unset';
  const fakeFetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    sawUrl = String(url);
    sawUserHeader = new Headers(init?.headers).get('x-forwarded-user');
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('<html>ok</html>'));
        c.close();
      },
    });
    return new Response(body, {
      status: 302,
      headers: {
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "frame-ancestors 'none'",
        location: 'http://mlflow:5000/#/experiments/1',
      },
    });
  };

  const req = new Request('https://os.agentic.datamasterclass.com/tools/mlflow/ajax-api/x?a=1', {
    headers: { host: 'os.agentic.datamasterclass.com', 'x-forwarded-proto': 'https' },
  });
  const res = await proxy(req, tool, ['ajax-api', 'x'], USER, fakeFetch as typeof fetch);

  assert.equal(sawUrl, 'http://mlflow:5000/ajax-api/x?a=1', 'path + query forwarded to upstream');
  assert.equal(sawUserHeader, null, 'mlflow is sso.none — no identity header');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('x-frame-options'), null);
  assert.ok(/frame-ancestors 'self'/.test(res.headers.get('content-security-policy') ?? ''));
  assert.equal(res.headers.get('location'), '/tools/mlflow/#/experiments/1');
  assert.equal(await res.text(), '<html>ok</html>', 'body streamed through unbuffered');
});

/* --------------------------------------------------- session SSO injection */

function okUpstream(): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return async () => new Response('<html>lf</html>', { status: 200, headers: { 'content-type': 'text/html' } });
}

test('proxy() session SSO injects a server-minted cookie upstream + sets it on the browser', async () => {
  const tool = fakeTool({ key: 'langfuse', basePath: '/tools/langfuse', upstream: 'http://lf:3000', sso: { mode: 'session' } });
  let sawCookie: string | null = null;
  const fakeFetch = async (_url: string | URL, init?: RequestInit): Promise<Response> => {
    sawCookie = new Headers(init?.headers).get('cookie');
    return okUpstream()(_url, init);
  };
  let provided = 0;
  const sessionSso = {
    active: () => false, // browser has no Langfuse session yet
    provide: async () => {
      provided++;
      return ['next-auth.session-token=THEJWT; Path=/; HttpOnly; SameSite=Lax'];
    },
  };

  const req = new Request('https://os/tools/langfuse/', { headers: { host: 'os' } });
  const res = await proxy(req, tool, [], USER, fakeFetch as typeof fetch, sessionSso);

  assert.equal(provided, 1, 'minted a session once');
  assert.ok(/next-auth\.session-token=THEJWT/.test(sawCookie ?? ''), 'injected session cookie upstream');
  const setCookies = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  assert.ok(setCookies.some((c) => /next-auth\.session-token=THEJWT/.test(c)), 'browser gets the session cookie');
  assert.ok(setCookies.some((c) => /Path=\/tools\/langfuse\//.test(c)), 'scoped to the tool prefix');
});

test('proxy() session SSO does NOT re-mint when the browser already has a session', async () => {
  const tool = fakeTool({ key: 'langfuse', basePath: '/tools/langfuse', upstream: 'http://lf:3000', sso: { mode: 'session' } });
  let provided = 0;
  const sessionSso = { active: () => true, provide: async () => { provided++; return ['x=y']; } };
  const req = new Request('https://os/tools/langfuse/', {
    headers: { host: 'os', cookie: 'next-auth.session-token=already' },
  });
  const res = await proxy(req, tool, [], USER, okUpstream() as typeof fetch, sessionSso);
  assert.equal(provided, 0, 'existing session → no server-side login');
  const setCookies = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  assert.equal(setCookies.length, 0, 'nothing injected');
});

// --- LiteLLM: one root path, two audiences -----------------------------------
// The gate is per PATH, not per tool: creators keep the key-free public Model Hub,
// everything else is admin-only with a server-minted session. Fail-closed.

test('LITELLM-GATE: the public Model Hub stays open to creator+', () => {
  const t = resolveTool('litellm')!;
  for (const role of ['creator', 'builder', 'domain_admin', 'admin'] as const) {
    const a = pathAccess(t, ['public', 'model_hub'], role);
    assert.equal(a.allowed, true, `${role} may open the public hub`);
    assert.equal(a.needsAdminSso, false, 'no credential is injected for the public hub');
  }
});

test('LITELLM-GATE: the admin console is admin-only and session-backed', () => {
  const t = resolveTool('litellm')!;
  for (const role of ['creator', 'builder', 'domain_admin'] as const) {
    assert.equal(pathAccess(t, ['models'], role).allowed, false, `${role} must NOT reach the console`);
  }
  const admin = pathAccess(t, ['models'], 'admin');
  assert.equal(admin.allowed, true);
  assert.equal(admin.needsAdminSso, true, 'the admin console needs the minted session');
});

test('LITELLM-GATE: the gate applies to sub-resources, not just the entry document', () => {
  const t = resolveTool('litellm')!;
  // A key-listing XHR fired by the console must be gated exactly like the page.
  assert.equal(pathAccess(t, ['key', 'list'], 'builder').allowed, false);
  assert.equal(pathAccess(t, ['spend', 'logs'], 'domain_admin').allowed, false);
  assert.equal(pathAccess(t, ['key', 'list'], 'admin').allowed, true);
});

test('LITELLM-GATE: the bare root is treated as console, not public', () => {
  const t = resolveTool('litellm')!;
  assert.equal(pathAccess(t, [], 'builder').allowed, false, 'the root must not leak the console to a builder');
  assert.equal(pathAccess(t, [], 'admin').allowed, true);
});

test('LITELLM-GATE: shared assets load for the public hub', () => {
  const t = resolveTool('litellm')!;
  assert.equal(isPublicPath(t, ['_next', 'static', 'chunks', 'x.js']), true, 'otherwise the public page renders unstyled');
});

test('TOOL-GATE: a tool without adminSso keeps the plain per-tool gate', () => {
  const lf = resolveTool('langfuse')!;
  assert.equal(lf.adminSso, undefined);
  assert.equal(pathAccess(lf, ['anything'], lf.minRole).allowed, true);
  assert.equal(pathAccess(lf, ['anything'], lf.minRole).needsAdminSso, false);
});

/* ------------------------------------------- upstream root path (LiteLLM) */

/** Capture the URL the proxy actually fetches upstream. */
async function targetFor(tool: Parameters<typeof proxy>[1], url: string, segs: string[]): Promise<string> {
  let sawUrl = '';
  const fakeFetch = async (u: string | URL): Promise<Response> => {
    sawUrl = String(u);
    return new Response('ok', { status: 200 });
  };
  await proxy(new Request(url, { headers: { host: 'os.example.com' } }), tool, segs, USER, fakeFetch as typeof fetch);
  return sawUrl;
}

test('ROOT-PATH: a tool mounted under the prefix KEEPS it (LiteLLM 404s without it)', async () => {
  const tool = fakeTool({
    key: 'litellm', basePath: '/tools/litellm',
    upstream: 'http://litellm:4000', upstreamRootPath: '/tools/litellm',
  });
  assert.equal(
    await targetFor(tool, 'https://os.example.com/tools/litellm/ui', ['ui']),
    'http://litellm:4000/tools/litellm/ui',
  );
});

test('ROOT-PATH: the trailing slash survives, or /ui -> /ui/ redirects forever', async () => {
  const tool = fakeTool({
    key: 'litellm', basePath: '/tools/litellm',
    upstream: 'http://litellm:4000', upstreamRootPath: '/tools/litellm',
  });
  assert.equal(
    await targetFor(tool, 'https://os.example.com/tools/litellm/ui/', ['ui']),
    'http://litellm:4000/tools/litellm/ui/',
  );
});

test('ROOT-PATH: assets keep the prefix too, so the UI can load them', async () => {
  const tool = fakeTool({
    key: 'litellm', basePath: '/tools/litellm',
    upstream: 'http://litellm:4000', upstreamRootPath: '/tools/litellm',
  });
  assert.equal(
    await targetFor(tool, 'https://os.example.com/tools/litellm/_next/static/x.js', ['_next', 'static', 'x.js']),
    'http://litellm:4000/tools/litellm/_next/static/x.js',
  );
});

test('ROOT-PATH: a tool WITHOUT one still has its prefix stripped', async () => {
  const tool = fakeTool({ key: 'mlflow', basePath: '/tools/mlflow', upstream: 'http://mlflow:5000' });
  assert.equal(
    await targetFor(tool, 'https://os.example.com/tools/mlflow/ajax-api/x', ['ajax-api', 'x']),
    'http://mlflow:5000/ajax-api/x',
  );
});

test('ROOT-PATH: the real litellm tool entry declares it', () => {
  const tool = resolveTool('litellm');
  assert.equal(tool?.upstreamRootPath, '/tools/litellm');
});

/* ------------------------------------- compressed upstream (ERR_CONTENT_DECODING_FAILED) */

async function withUpstream(
  body: string,
  gzip: boolean,
  fn: (origin: string) => Promise<void>,
): Promise<void> {
  const http = await import('node:http');
  const zlib = await import('node:zlib');
  const payload = gzip ? zlib.gzipSync(body) : Buffer.from(body);
  const server = http.createServer((_req, res) => {
    const h: Record<string, string | number> = { 'content-type': 'text/html', 'content-length': payload.length };
    if (gzip) h['content-encoding'] = 'gzip';
    res.writeHead(200, h);
    res.end(payload);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test('proxy() with a gzip upstream: fetch decodes the body, so Content-Encoding + Content-Length are dropped', async () => {
  const html = '<html>' + 'langfuse '.repeat(500) + '</html>';
  await withUpstream(html, true, async (origin) => {
    const tool = fakeTool({ key: 'langfuse', basePath: '/tools/langfuse', upstream: origin });
    const req = new Request('https://os.example.com/tools/langfuse/', { headers: { host: 'os.example.com' } });
    // Real global fetch (undici), exactly what the route uses in production.
    const res = await proxy(req, tool, [], USER);
    assert.equal(res.headers.get('content-encoding'), null, 'a decoded body must not claim gzip');
    assert.equal(res.headers.get('content-length'), null, 'the compressed length no longer matches');
    assert.equal(await res.text(), html, 'the browser gets the plain, complete body');
  });
});

test('proxy() with an uncompressed upstream keeps Content-Length (negative twin)', async () => {
  const html = '<html>plain</html>';
  await withUpstream(html, false, async (origin) => {
    const tool = fakeTool({ key: 'langfuse', basePath: '/tools/langfuse', upstream: origin });
    const req = new Request('https://os.example.com/tools/langfuse/', { headers: { host: 'os.example.com' } });
    const res = await proxy(req, tool, [], USER);
    assert.equal(res.headers.get('content-length'), String(Buffer.byteLength(html)));
    assert.equal(await res.text(), html);
  });
});

test('transformResponseHeaders drops hop-by-hop headers and keeps an encoding fetch does not decode', () => {
  const out = transformResponseHeaders({
    headers: new Headers({ connection: 'keep-alive', 'keep-alive': 'timeout=5', 'content-encoding': 'compress', 'content-length': '10' }),
    tool: fakeTool({}),
    upstreamOrigin: 'http://x:9000',
    proto: 'https',
    host: 'os.example.com',
  });
  assert.equal(out.get('connection'), null);
  assert.equal(out.get('keep-alive'), null);
  assert.equal(out.get('content-encoding'), 'compress', 'fetch passes unknown codings through raw');
  assert.equal(out.get('content-length'), '10');
});

test('zstd is NOT treated as decoded (Node 22.13 undici passes it through): its headers are kept', () => {
  const out = transformResponseHeaders({
    headers: new Headers({ 'content-encoding': 'zstd', 'content-length': '42' }),
    tool: fakeTool({}),
    upstreamOrigin: 'http://x:9000',
    proto: 'https',
    host: 'os.example.com',
  });
  assert.equal(out.get('content-encoding'), 'zstd');
  assert.equal(out.get('content-length'), '42');
});

test('upstream requests ask only for codings fetch decodes, whatever the browser accepts', () => {
  const h = buildUpstreamHeaders({
    tool: fakeTool({}),
    user: USER,
    incoming: new Headers({ 'accept-encoding': 'gzip, deflate, br, zstd' }),
    proto: 'https',
    host: 'os.example.com',
  });
  assert.equal(h.get('accept-encoding'), 'gzip, deflate, br');
  assert.equal(/zstd/.test(h.get('accept-encoding') ?? ''), false);
});

test('proxy() sends the narrowed Accept-Encoding to a real upstream', async () => {
  const http = await import('node:http');
  let seen = '';
  const server = http.createServer((req, res) => { seen = String(req.headers['accept-encoding'] ?? ''); res.end('ok'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  try {
    const tool = fakeTool({ key: 'langfuse', basePath: '/tools/langfuse', upstream: `http://127.0.0.1:${port}` });
    const req = new Request('https://os.example.com/tools/langfuse/', { headers: { host: 'os.example.com', 'accept-encoding': 'zstd, br' } });
    await (await proxy(req, tool, [], USER)).text();
    assert.equal(seen, 'gzip, deflate, br');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
