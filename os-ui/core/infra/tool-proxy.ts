/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import 'server-only';
import { config } from '@core/kernel/config';
import { dagsterReadOnlyUpstream } from '@core/adapters/health/console-probe';
import { ALL_SESSION_COOKIE_NAMES, ROLES, type Role } from '@core/kernel/session';

/**
 * Same-origin, server-proxied tool embedding.
 *
 * Every embeddable backend tool is reachable at
 * `https://<os-host>/tools/<key>/…` — served BY the os-ui Node server, never a
 * client-side or localhost address. The browser only ever presents the OS
 * session cookie; this module turns that into whatever the upstream tool needs:
 *
 *  - `sso.mode:'header'` — Level-1 trusted-proxy SSO: inject `X-Forwarded-User`
 *    (+ an optional tool-specific alias), a preferred-
 *    username, and a role header mapped through `roleMap`. The tool auto-
 *    provisions the account on first request. Credentials never touch the wire.
 *  - `sso.mode:'basic'` — inject a shared server-side credential as HTTP Basic
 *    (the browser never sees it). For tools fronted by a single service login.
 *  - `sso.mode:'session'` — the tool has NO trusted-header mode (Langfuse's
 *    NextAuth). The proxy signs a server-only service account in server-side and
 *    injects the resulting session cookie (lib/tool-sso-langfuse.ts) so no second
 *    login is shown; the password never reaches the browser.
 *  - `sso.mode:'none'` — no per-user account exists (MLflow/Dagster OSS);
 *    the proxy + role gate IS the access control. Nothing is injected.
 *
 * On the way back it strips `X-Frame-Options`, pins CSP `frame-ancestors 'self'`
 * (so the OS shell can iframe it but nobody else can), and rewrites `Location`
 * + `Set-Cookie; Path=` into the `/tools/<key>` prefix. The body is STREAMED —
 * never buffered — so large tool pages and downloads pass straight through.
 */

export type Protocol = 'http' | 'ws';
export type SsoMode = 'header' | 'basic' | 'session' | 'none';

export type ToolSso = {
  mode: SsoMode;
  /** Header the tool reads the username from (canonical X-Forwarded-User is always set too). */
  userHeader?: string;
  /** Where the mapped role lands (default X-Forwarded-Roles). */
  rolesHeader?: string;
  /** OS role → tool role/group string. */
  roleMap?: Partial<Record<Role, string>>;
  /** For mode:'basic' — a shared server-side credential (resolved from config). */
  basic?: { user: string; pass: string };
};

export type Tool = {
  key: string;
  title: string;
  /** Server-side upstream base URL (in-cluster Service), reused from lib/config.ts. */
  upstream: string;
  protocol: Protocol;
  frame: 'strip';
  basePath: string;
  /** Lowest role (by rank) allowed to open the tool. */
  minRole: Role;
  /** false → no framable UI (WebSocket-only or headless): render a status panel, not an iframe. */
  embeddable: boolean;
  sso: ToolSso;
  /**
   * Sub-paths (relative to basePath, no leading slash) that a `minRole` user may
   * open WITHOUT a credential. Everything else then requires `adminSso` and the
   * admin role. Needed because an upstream has ONE root path: LiteLLM serves its
   * key-free public model hub and its full admin console from the same prefix, so
   * the gate has to be per-path rather than per-tool. A prefix match: 'public' also
   * admits 'public/model_hub/anything'.
   */
  publicPaths?: string[];
  /**
   * Set when the UPSTREAM is itself mounted under the proxy prefix, so the
   * prefix must be KEPT rather than stripped.
   *
   * The usual contract is the opposite: a reverse proxy strips its prefix and
   * the app uses a root-path setting only to build outgoing URLs. LiteLLM does
   * not work that way — with `SERVER_ROOT_PATH=/tools/litellm` it serves its UI
   * at `/tools/litellm/ui/` and answers **404** on `/ui/`. Verified against the
   * live pod. Without this, the proxy forwards the stripped path, LiteLLM 404s,
   * and its `/ui` -> `/ui/` redirect bounces until it lands on that 404.
   */
  upstreamRootPath?: string;
  /**
   * Where "open the console" lands, when that is not `basePath/`. LiteLLM's root is its Swagger
   * page (blank behind the prefix); its admin console is `/tools/litellm/ui/`.
   */
  consolePath?: string;
  /**
   * How to authenticate the ADMIN-only part of a tool that also has a public part.
   * Its presence is what makes the non-public paths admin-gated at all.
   */
  adminSso?: ToolSso;
  note?: string;
  /**
   * Set when the tool CANNOT render inside the same-origin `/tools/<key>` frame
   * and must open in its own tab instead (the Tier-2 pattern). The classic cause:
   * the tool's SPA loads ROOT-ABSOLUTE assets (`/_next/*`, `/static/*`, `/api/*`)
   * that resolve against the OS origin and collide with os-ui's OWN Next.js routes
   * → every chunk 404s → blank iframe. `consoleUrl` is the tool's own
   * external URL (its ingress) — may be `''` when the operator configured none;
   * the UI then says so honestly instead of rendering a dead link.
   */
  ownTab?: { reason: string; consoleUrl: string };
  /**
   * Set when serving this console under `/tools/<key>` is deliberately NOT built yet (an open
   * decision). The tool then reports `pending` in Platform → Tool consoles and the proxy answers
   * 404 even if its switch were on.
   */
  deferred?: string;
  /**
   * The cookie names of the tool's server-minted (admin) session. With `adminSso`, these are
   * removed from every forwarded request that is not an admin console request (a public path, or
   * a non-admin), the minted ones carry `Secure; SameSite=Strict` (+ `HttpOnly` when the tool's UI
   * does not read them), and OS logout expires them (`toolSessionCookieExpiries`).
   */
  sessionCookies?: { names: string[]; httpOnly: boolean };
};

/** Structural principal — avoids importing the server-only auth facade into tests. */
export type Principal = { id: string; name: string; domains: string[]; role: Role };

/* ------------------------------------------------------------------ langfuse */

/** The base path the langfuse-oss web image is BUILT with (NEXT_PUBLIC_BASE_PATH, images/extensions/langfuse-oss). */
export const LANGFUSE_CONSOLE_BASE_PATH = '/tools/langfuse';

/**
 * The Langfuse console entry, derived from the address the OS already calls Langfuse at (LANGFUSE_URL).
 *
 * The langfuse-oss image serves EVERYTHING under `/tools/langfuse` (Next.js `basePath` is build-time), so
 * on an install running it LANGFUSE_URL ends with that path: the console is then proxied like Dagster
 * and LiteLLM, with the origin as upstream and the prefix forwarded. The server-side NextAuth sign-in
 * (`tool-sso-langfuse.ts`) uses LANGFUSE_URL, so it reaches `/tools/langfuse/api/auth/*` unchanged.
 *
 * An image served at the site root (the upstream image, i.e. the rollback overlay
 * `deploy/overlays/langfuse-upstream-image.yaml`) loads root-absolute /_next and /api, which collide with
 * os-ui's own routes inside the frame: that console stays an own tab and reports `pending`, as before.
 */
export function langfuseTool(langfuseUrl: string, consoleUrl: string): Tool {
  const base: Tool = {
    key: 'langfuse',
    title: 'Langfuse',
    upstream: langfuseUrl,
    protocol: 'http',
    frame: 'strip',
    basePath: LANGFUSE_CONSOLE_BASE_PATH,
    // Admin-only: the embedded console shows EVERY project trace (agent I/O
    // across users), unlike the per-user-scoped Monitoring API. Non-admins use
    // Monitoring for their own traces.
    minRole: 'admin',
    embeddable: true,
    sso: { mode: 'session' }, // NextAuth: proxy signs a server-only account in.
    note: 'NextAuth SSO — the proxy establishes the session server-side (lib/tool-sso-langfuse.ts); no second login, password never reaches the browser.',
  };
  const url = langfuseUrl.replace(/\/+$/, '');
  const origin = url.slice(0, -LANGFUSE_CONSOLE_BASE_PATH.length);
  if (url.endsWith(LANGFUSE_CONSOLE_BASE_PATH) && /^https?:\/\/[^/]+$/.test(origin)) {
    return { ...base, upstream: origin, upstreamRootPath: LANGFUSE_CONSOLE_BASE_PATH };
  }
  return {
    ...base,
    ownTab: {
      reason: 'This install runs a Langfuse image served at the site root: its scripts and API calls target /_next and /api, which collide with the OS’s own routes inside the embedded frame. The langfuse-oss image (base path /tools/langfuse) is served here.',
      consoleUrl,
    },
  };
}

/* ------------------------------------------------------------------ registry */

/**
 * The tool registry. Upstreams reuse the server-side URLs already in
 * lib/config.ts. `minRole` is the OS-side access gate; `sso.roleMap` is the
 * downstream provisioning role. WS / headless tools carry `embeddable:false`
 * and are documented here so the surface stays a single source of truth even
 * though the HTTP proxy will not serve them.
 */
export const TOOLS: Record<string, Tool> = {
  // --- Pilot + HTTP-embeddable tools (served now) -------------------------
  mlflow: {
    key: 'mlflow',
    title: 'MLflow',
    upstream: config.mlflowUrl,
    protocol: 'http',
    frame: 'strip',
    basePath: '/tools/mlflow',
    minRole: 'creator',
    embeddable: true,
    sso: { mode: 'none' }, // MLflow OSS has no per-user accounts; proxy+role is the gate.
    note: 'MLflow OSS is unauthenticated internally; the OS role gate is the access control.',
  },
  // Served through the proxy when the install runs the langfuse-oss image (LANGFUSE_URL ends with
  // /tools/langfuse); an own tab, `pending`, for an image at the site root. See `langfuseTool`.
  langfuse: langfuseTool(config.langfuseUrl, config.langfuseConsoleUrl),
  litellm: {
    key: 'litellm',
    title: 'LLM Gateway',
    upstream: config.litellmUrl,
    protocol: 'http',
    frame: 'strip',
    basePath: '/tools/litellm',
    // TWO audiences behind one root path (SERVER_ROOT_PATH=/tools/litellm, set in the
    // chart — which is also why this tool CAN be framed where Langfuse cannot):
    //   • creator+ → the public, key-free Model Hub, no credential injected.
    //   • admin    → the full admin console, with a UI-only session minted
    //                server-side (tool-sso-litellm.ts). The proxy master key is
    //                never used for this and never reaches the browser.
    minRole: 'creator',
    embeddable: true,
    sso: { mode: 'none' },
    publicPaths: ['public', 'get_favicon', 'favicon.ico', '_next'],
    // LiteLLM is mounted UNDER this prefix (SERVER_ROOT_PATH in the chart), so
    // the prefix is forwarded, not stripped. See `upstreamRootPath`.
    upstreamRootPath: '/tools/litellm',
    consolePath: '/tools/litellm/ui/',
    adminSso: { mode: 'session' },
    // The names LiteLLM's UI session has used (core/infra/tool-sso-litellm.ts). Stripped from every
    // request that is not an admin console request, hardened when minted, expired on OS logout.
    // NOT HttpOnly: the dashboard's JS reads `token` via document.cookie (checked in the
    // litellm-database 1.109.1 image), so HttpOnly would sign the admin out of the console.
    sessionCookies: { names: ['token', 'litellm_session', 'session_token'], httpOnly: false },
    note: "Public Model Hub for everyone; the full admin console (models, keys, budgets, guardrails) is admin-only with a server-minted UI session — no second login, no credential in the browser.",
  },
  opensearch: {
    key: 'opensearch',
    title: 'OpenSearch Dashboards',
    upstream: config.opensearchDashboardsInternalUrl,
    protocol: 'http',
    frame: 'strip',
    basePath: '/tools/opensearch',
    minRole: 'builder',
    embeddable: true,
    sso: {
      mode: 'header',
      roleMap: { admin: 'all_access', builder: 'read', 'creator': 'read' },
    },
    note: 'Proxy/JWT header auth; admin → all_access, else read.',
    deferred: 'OpenSearch Dashboards under /tools waits on an owner decision (its security plugin and base path).',
  },
  // Dagster: the READ-ONLY webserver (`dagsterWebserver.enableReadOnly` in the chart), which
  // cannot launch runs, toggle schedules or wipe assets. Both webservers run with
  // `--path-prefix /tools/dagster` (`dagsterWebserver.pathPrefix`), so their Next.js chunks and
  // GraphQL calls live under this prefix, and the prefix is forwarded rather than stripped (as
  // for LiteLLM). Dagster OSS has no login of its own: the OS sign-in plus the admin gate ARE the
  // access control, and the chart's NetworkPolicy admits only os-ui to the read-only webserver.
  // Live updates (GraphQL subscriptions over a WebSocket) do not pass this HTTP proxy: pages
  // render and refresh on navigation, without the live push. `DAGSTER_READONLY_URL` empty ⇒ the
  // console reports "not set up on this install".
  dagster: {
    key: 'dagster',
    title: 'Dagster',
    upstream: dagsterReadOnlyUpstream(),
    protocol: 'http',
    frame: 'strip',
    basePath: '/tools/dagster',
    upstreamRootPath: '/tools/dagster',
    minRole: 'admin',
    embeddable: true,
    sso: { mode: 'none' },
    note: 'Read-only webserver behind the OS sign-in (admins only). WebSocket live updates do not pass the proxy.',
  },

  // --- Documented, NOT HTTP-embeddable (status panel / native / WS-ingress) --
  jupyterhub: {
    key: 'jupyterhub',
    title: 'JupyterHub',
    upstream: config.jupyterhubUrl,
    protocol: 'ws',
    frame: 'strip',
    basePath: '/tools/jupyterhub',
    minRole: 'creator',
    embeddable: false,
    sso: { mode: 'header', userHeader: 'X-Forwarded-User' }, // RemoteUserAuthenticator
    note: 'Kernels/terminals need WebSockets — served via the ingress WS path rule, not this proxy.',
    // Honest refusal, styled: the card replaces the raw 501 JSON the iframe
    // used to show when JupyterHub was opened from the grid.
    ownTab: {
      reason: 'JupyterHub kernels and terminals run over WebSockets, which this HTTP frame cannot carry.',
      consoleUrl: config.jupyterhubConsoleUrl,
    },
  },
};


export function resolveTool(key: string): Tool | undefined {
  return Object.prototype.hasOwnProperty.call(TOOLS, key) ? TOOLS[key] : undefined;
}

/* ---------------------------------------------------------------- role gate */

/** True when `role` ranks at or above `minRole` (creator<builder<domain_admin<admin). */
/**
 * Is this sub-path one of the tool's public ones? Prefix match on the first
 * segments, so 'public' admits 'public/model_hub/…'. Asset prefixes must be listed
 * too, otherwise the public page loads without its own CSS.
 */
export function isPublicPath(tool: Tool, pathSegments: string[]): boolean {
  if (!tool.publicPaths || tool.publicPaths.length === 0) return false;
  const joined = pathSegments.join('/');
  return tool.publicPaths.some((p) => joined === p || joined.startsWith(`${p}/`));
}

/**
 * The per-request decision for a tool that has both a public and an admin surface.
 * Fail-closed: a tool WITH adminSso denies every non-public path to anyone below
 * admin, so a builder gets our 403 instead of the upstream's login form.
 */
export function pathAccess(
  tool: Tool,
  pathSegments: string[],
  role: Role,
): { allowed: boolean; needsAdminSso: boolean } {
  if (!tool.adminSso) return { allowed: roleAllowed(role, tool.minRole), needsAdminSso: false };
  if (isPublicPath(tool, pathSegments)) {
    return { allowed: roleAllowed(role, tool.minRole), needsAdminSso: false };
  }
  return { allowed: roleAllowed(role, 'admin'), needsAdminSso: true };
}

export function roleAllowed(role: Role, minRole: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(minRole);
}

/* ------------------------------------------------- tool consoles (exposure) */

/**
 * Who may open a tool CONSOLE through the proxy once an admin has switched it on. Consoles
 * show cross-user data (every trace, every key, every run), so they are admin-only. The one
 * non-admin audience is a tool's `publicPaths` (LiteLLM's Model Hub), a product feature.
 */
export const CONSOLE_ROLE: Role = 'admin';

export type ConsoleAvailability =
  | { state: 'available' }
  | { state: 'not-set-up'; reason: string }
  | { state: 'pending'; reason: string };

/**
 * Can this install serve the tool's console under `/tools/<key>` at all? Static facts only (the
 * registry and config); Platform → Tool consoles adds a live reachability probe on top.
 *   - `pending`    — deliberately not built yet (`deferred`), or structurally not servable here
 *                    (`ownTab`, WebSocket-only, not embeddable).
 *   - `not-set-up` — no upstream address configured on this install.
 */
export function consoleAvailability(tool: Tool): ConsoleAvailability {
  if (tool.deferred) return { state: 'pending', reason: tool.deferred };
  if (tool.ownTab) return { state: 'pending', reason: tool.ownTab.reason };
  if (!tool.embeddable || tool.protocol !== 'http') {
    return { state: 'pending', reason: tool.note ?? `${tool.title} cannot be served through the HTTP proxy` };
  }
  if (!tool.upstream.trim()) return { state: 'not-set-up', reason: `${tool.title} has no address configured on this install` };
  return { state: 'available' };
}

/**
 * The first unsafe path segment (after URL decoding), or `null`. A `.`/`..` segment or one that
 * carries a separator (`/`, `\`) or NUL would let a request walk out of the tool's prefix on the
 * upstream (or past a public-path check); the proxy refuses it before anything is forwarded.
 */
export function unsafePathSegment(segments: string[]): string | null {
  for (const s of segments) {
    if (s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\u0000')) return s;
  }
  return null;
}

export type ToolGate = { status: 200 | 403 | 404; needsAdminSso: boolean; reason: string };

/**
 * THE per-request decision of the `/tools/<key>/…` proxy. Pure: the caller reads the admin's
 * switch (`exposed`, default false) from the settings store and passes it in.
 *   - A public path (LiteLLM's Model Hub) keeps its own audience, switch or no switch.
 *   - Everything else is a console path: 404 while the switch is off or the console cannot be
 *     served (admins included: an off console does not exist), then 403 below CONSOLE_ROLE.
 */
export function gateToolRequest(args: { tool: Tool; path: string[]; role: Role; exposed: boolean }): ToolGate {
  const { tool, path, role, exposed } = args;
  if (tool.adminSso && isPublicPath(tool, path)) {
    return roleAllowed(role, tool.minRole)
      ? { status: 200, needsAdminSso: false, reason: 'public path' }
      : { status: 403, needsAdminSso: false, reason: `Your role (${role}) cannot open this part of ${tool.title}` };
  }
  if (!exposed) return { status: 404, needsAdminSso: false, reason: `${tool.title} is not switched on` };
  const availability = consoleAvailability(tool);
  if (availability.state !== 'available') return { status: 404, needsAdminSso: false, reason: availability.reason };
  if (!roleAllowed(role, CONSOLE_ROLE)) {
    return { status: 403, needsAdminSso: false, reason: `Your role (${role}) cannot open the ${tool.title} console` };
  }
  return { status: 200, needsAdminSso: Boolean(tool.adminSso), reason: 'console' };
}

/**
 * Where a short address (`/litellm`, `/dagster`, …) sends the caller: the tool's `consolePath`
 * (LiteLLM: `/tools/litellm/ui/`) or else `/tools/<key>/`, for an
 * admin when the console is switched on and servable here, otherwise `null` (the route answers
 * 404, so an off or unknown tool is indistinguishable from a page that does not exist).
 */
export function shortAddressFor(key: string, ctx: { exposed: boolean; role: Role }): string | null {
  const tool = resolveTool(key);
  if (!tool) return null;
  const gate = gateToolRequest({ tool, path: [], role: ctx.role, exposed: ctx.exposed });
  return gate.status === 200 ? (tool.consolePath ?? `${tool.basePath}/`) : null;
}

/* ---------------------------------------------------- response transforms */

/** Strip any upstream `frame-ancestors` and pin it to `'self'` so only the OS shell may frame. */
export function rewriteCsp(csp: string): string {
  const kept = csp
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d.length > 0 && !/^frame-ancestors\b/i.test(d));
  kept.push("frame-ancestors 'self'");
  return kept.join('; ');
}

/**
 * Rewrite a redirect target so it stays inside the tool's `/tools/<key>` prefix. For an upstream
 * mounted UNDER a root path (`upstreamRootPath`, Dagster and LiteLLM), an absolute redirect already
 * carries that path: it is taken off before the prefix goes on, or `/tools/dagster` would double.
 */
export function rewriteLocation(location: string, upstreamOrigin: string, basePath: string, upstreamRootPath?: string): string {
  if (location.startsWith(upstreamOrigin)) {
    let rest = location.slice(upstreamOrigin.length);
    if (upstreamRootPath && (rest === upstreamRootPath || rest.startsWith(`${upstreamRootPath}/`) || rest.startsWith(`${upstreamRootPath}?`) || rest.startsWith(`${upstreamRootPath}#`))) {
      rest = rest.slice(upstreamRootPath.length);
    }
    return basePath + (rest.startsWith('/') || rest === '' ? rest : '/' + rest);
  }
  if (location.startsWith('/')) {
    return location.startsWith(basePath + '/') || location === basePath ? location : basePath + location;
  }
  return location; // relative or external — leave untouched
}

/** Move a Set-Cookie `Path=` under the tool prefix and drop `Domain=` (host-only on the OS origin). */
export function rewriteSetCookie(cookie: string, basePath: string): string {
  let out = cookie
    .split(';')
    .map((a) => a.trim())
    .filter((a) => a.length > 0 && !/^domain=/i.test(a))
    .join('; ');
  if (/;\s*path=/i.test(out) || /^path=/i.test(out)) {
    out = out.replace(/(^|;\s*)path=\/?([^;]*)/i, (_m, pre, rest) => `${pre}Path=${basePath}/${rest}`);
  } else {
    out += `; Path=${basePath}/`;
  }
  return out;
}

/**
 * Response headers that describe the upstream HOP, not the body we hand the browser. Node's
 * fetch (undici) transparently decodes gzip/deflate/br/zstd, so the body we re-stream is
 * already plain bytes: forwarding the upstream `Content-Encoding` makes the browser try to
 * decode it a second time (ERR_CONTENT_DECODING_FAILED on /tools/langfuse/), and the upstream
 * `Content-Length` is the COMPRESSED length, which would truncate the decoded body. Hop-by-hop
 * headers (RFC 9110 §7.6.1) never cross a proxy.
 */
const DROP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
/**
 * The content codings fetch() decodes before handing us the body. NOT zstd: the os-ui image runs
 * Node 22.13.1 (images/base/os-ui/Dockerfile), whose undici passes zstd through still compressed.
 * The proxy also asks upstreams for exactly these codings (UPSTREAM_ACCEPT_ENCODING), so a zstd
 * body cannot arrive in the first place.
 */
const FETCH_DECODED_CODINGS = new Set(['gzip', 'x-gzip', 'deflate', 'br']);
/** The Accept-Encoding every upstream request carries: only codings fetch() decodes. */
export const UPSTREAM_ACCEPT_ENCODING = 'gzip, deflate, br';

/** True when fetch() already decoded the body, so the encoding + length headers no longer apply. */
export function bodyWasDecoded(contentEncoding: string | null): boolean {
  if (!contentEncoding) return false;
  return contentEncoding
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .some((c) => FETCH_DECODED_CODINGS.has(c));
}

/** Build the transformed response headers (frame-strip + CSP + Location + Set-Cookie + hop/encoding strip). */
export function transformResponseHeaders(args: {
  headers: Headers;
  tool: Tool;
  upstreamOrigin: string;
  proto: string;
  host: string;
}): Headers {
  const { headers, tool, upstreamOrigin } = args;
  const out = new Headers();
  const decoded = bodyWasDecoded(headers.get('content-encoding'));
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (DROP_RESPONSE_HEADERS.has(lower)) continue;
    if (decoded && (lower === 'content-encoding' || lower === 'content-length')) continue;
    if (lower === 'x-frame-options') continue; // never let the tool forbid framing
    if (lower === 'set-cookie') continue; // handled below via getSetCookie()
    if (lower === 'content-security-policy') {
      out.set(name, rewriteCsp(value));
      continue;
    }
    if (lower === 'location') {
      out.set(name, rewriteLocation(value, upstreamOrigin, tool.basePath, tool.upstreamRootPath));
      continue;
    }
    out.set(name, value);
  }
  // Set-Cookie is multi-valued; getSetCookie() preserves each entry.
  const cookies = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const c of cookies) out.append('set-cookie', rewriteSetCookie(c, tool.basePath));
  return out;
}

/* ----------------------------------------------------- request / SSO headers */

// Hop-by-hop + identity-shadowing headers we never forward from the browser.
const DROP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
  // Never let a client spoof the trusted-proxy identity headers.
  'x-forwarded-user',
  'x-forwarded-preferred-username',
  'x-forwarded-roles',
  'x-webauth-user',
]);

/** Remove the OS session cookie so it never reaches the upstream tool; keep the tool's own cookies. */
function filterCookies(cookie: string): string {
  return cookie
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !ALL_SESSION_COOKIE_NAMES.some((n) => c.startsWith(`${n}=`)))
    .join('; ');
}

/** Build the upstream request headers: forwarded chain + SSO injection. */
export function buildUpstreamHeaders(args: {
  tool: Tool;
  user: Principal;
  incoming: Headers;
  proto: string;
  host: string;
}): Headers {
  const { tool, user, incoming, proto, host } = args;
  const h = new Headers();
  for (const [name, value] of incoming) {
    if (DROP_REQUEST_HEADERS.has(name.toLowerCase())) continue;
    if (name.toLowerCase() === 'cookie') {
      const kept = filterCookies(value);
      if (kept) h.set('cookie', kept);
      continue;
    }
    h.set(name, value);
  }

  // Only codings fetch() decodes: the browser's own list (zstd in Chrome) would reach the upstream
  // otherwise, and a body fetch cannot decode would be sent on without its Content-Encoding.
  h.set('accept-encoding', UPSTREAM_ACCEPT_ENCODING);

  // Forwarded chain so the tool can build correct absolute URLs behind the prefix.
  h.set('x-forwarded-proto', proto);
  h.set('x-forwarded-host', host);
  h.set('x-forwarded-prefix', tool.basePath);

  if (tool.sso.mode === 'header') {
    h.set('x-forwarded-user', user.id);
    h.set('x-forwarded-preferred-username', user.id);
    if (tool.sso.userHeader && tool.sso.userHeader.toLowerCase() !== 'x-forwarded-user') {
      h.set(tool.sso.userHeader, user.id);
    }
    const role = tool.sso.roleMap?.[user.role] ?? user.role;
    h.set(tool.sso.rolesHeader ?? 'x-forwarded-roles', role);
  } else if (tool.sso.mode === 'basic' && tool.sso.basic) {
    const token = Buffer.from(`${tool.sso.basic.user}:${tool.sso.basic.pass}`).toString('base64');
    h.set('authorization', `Basic ${token}`);
  }
  return h;
}

/* --------------------------------------------------------------- the proxy */

/**
 * Server-side session establishment for `sso.mode:'session'` tools (Langfuse).
 * `active` answers "does the browser already carry a tool session?"; `provide`
 * mints one (full Set-Cookie strings) server-side. Kept as an injected seam so
 * lib/tool-proxy stays free of any one tool's auth specifics + is unit-testable.
 */
export type SessionSso = {
  active: (cookieHeader: string | null) => boolean;
  provide: () => Promise<string[]>;
};

/** `name=value` from a Set-Cookie string (attributes dropped) — for the Cookie request header. */
function setCookiePair(setCookie: string): string {
  return setCookie.split(';', 1)[0].trim();
}

/** Drop the named cookies from a Cookie header; keep the rest in order. */
export function stripCookies(cookieHeader: string, names: string[]): string {
  return cookieHeader
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !names.some((n) => c.startsWith(`${n}=`)))
    .join('; ');
}

/**
 * A server-minted session cookie as the browser keeps it: `Secure; SameSite=Strict` always (it is
 * a credential and only ever used same-origin), `HttpOnly` unless the tool's own UI reads it.
 */
export function hardenSessionCookie(setCookie: string, httpOnly: boolean): string {
  const attrs = setCookie.split(';').map((a) => a.trim()).filter((a) => a.length > 0 && !/^(secure|samesite=.*|httponly)$/i.test(a));
  attrs.push('Secure', 'SameSite=Strict');
  if (httpOnly) attrs.push('HttpOnly');
  return attrs.join('; ');
}

/**
 * Set-Cookie lines that expire every tool's server-minted session under its prefix — sent by OS
 * logout, so a signed-out browser keeps no tool credential (the LiteLLM UI session).
 */
export function toolSessionCookieExpiries(): string[] {
  const out: string[] = [];
  for (const tool of Object.values(TOOLS)) {
    for (const name of tool.sessionCookies?.names ?? []) {
      out.push(`${name}=; Path=${tool.basePath}/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; SameSite=Strict`);
    }
  }
  return out;
}

/**
 * Reverse-proxy one request to a tool upstream and stream the response back with
 * the header transforms applied. `fetchImpl` is injectable for tests. For
 * session-SSO tools the caller passes `sessionSso`; when the browser has no tool
 * session yet, the proxy injects a server-minted one into BOTH this upstream
 * request and the browser response, so the console loads already logged-in.
 */
export async function proxy(
  req: Request,
  tool: Tool,
  pathSegments: string[],
  user: Principal,
  fetchImpl: typeof fetch = fetch,
  sessionSso?: SessionSso,
  opts: { adminRequest?: boolean } = {},
): Promise<Response> {
  const reqUrl = new URL(req.url);
  const host = req.headers.get('host') ?? reqUrl.host;
  const proto = req.headers.get('x-forwarded-proto') ?? reqUrl.protocol.replace(':', '');
  const upstreamOrigin = new URL(tool.upstream).origin;

  const path = pathSegments.map(encodeURIComponent).join('/');
  // Keep the trailing slash. LiteLLM answers `/ui` with a 307 to `/ui/`; dropping
  // the slash on the way back makes that redirect bounce forever.
  const trailing = path && reqUrl.pathname.endsWith('/') ? '/' : '';
  const target = `${tool.upstream}${tool.upstreamRootPath ?? ''}/${path}${trailing}${reqUrl.search}`;

  const headers = buildUpstreamHeaders({ tool, user, incoming: req.headers, proto, host });
  // A tool with a public part (LiteLLM's Model Hub) never receives the admin session on a request
  // that is not an admin console request: a browser that still holds it (an admin's, or one left
  // behind) must not turn a public-path or non-admin request into an admin one upstream.
  if (tool.adminSso && tool.sessionCookies && !opts.adminRequest) {
    const kept = stripCookies(headers.get('cookie') ?? '', tool.sessionCookies.names);
    if (kept) headers.set('cookie', kept);
    else headers.delete('cookie');
  }
  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  // Session SSO: mint + inject a tool session when the browser lacks one. On any
  // provider failure we inject nothing and forward as-is (the tool shows its own
  // login) — never a hard error. Applies to a session-SSO tool (Langfuse) AND to the
  // admin part of a tool whose `adminSso` is a session (LiteLLM's console): the route
  // passes `sessionSso` for the latter only on an admin path (`needsAdminSso`).
  const sessionMode = tool.sso.mode === 'session' || tool.adminSso?.mode === 'session';
  let injectedSetCookies: string[] = [];
  if (sessionMode && sessionSso && !sessionSso.active(req.headers.get('cookie'))) {
    const minted = await sessionSso.provide();
    if (minted.length > 0) {
      const pairs = minted.map(setCookiePair);
      const existing = headers.get('cookie');
      headers.set('cookie', [existing, ...pairs].filter(Boolean).join('; '));
      injectedSetCookies = minted;
    }
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    redirect: 'manual', // we rewrite Location ourselves
  };
  if (hasBody) {
    init.body = req.body;
    init.duplex = 'half'; // required by Node fetch when streaming a request body
  }

  const upstream = await fetchImpl(target, init as RequestInit);
  const outHeaders = transformResponseHeaders({
    headers: upstream.headers,
    tool,
    upstreamOrigin,
    proto,
    host,
  });
  // Persist the minted session on the browser (scoped to the tool prefix) so the
  // next /tools/<key> request carries it and we skip the server-side login.
  for (const c of injectedSetCookies) {
    outHeaders.append('set-cookie', hardenSessionCookie(rewriteSetCookie(c, tool.basePath), tool.sessionCookies?.httpOnly ?? true));
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}
