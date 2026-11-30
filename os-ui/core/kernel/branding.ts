/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    Configurable branding — the server loader
 * USER STORY: As an operator I set `osUI.branding` in the Helm values; os-ui reads it once from the
 *             mounted ConfigMap and every surface (sign-in, sidebar, tab title, mail, MCP) uses it. A
 *             broken value never takes the OS down: it is logged and the built-in brand is used.
 * ARCHITECTURE:
 *   - The chart mounts ConfigMap `os-ui-branding` read-only at /etc/os-branding (branding.json, logo.svg,
 *     favicon.svg) only when something is set, with a checksum annotation so a change rolls the pod — so
 *     this reads the directory ONCE per process and caches it. Absent directory = defaults, silently.
 *   - Validation, SVG sanitising, contrast and CSS live in the pure core/kernel/branding-model.ts.
 *   - TENANT OVERRIDE: Platform → Tenant settings (tabs/admin/lib/settings.ts) PUBLISHES its `branding`
 *     here on every hydrate/update (the kernel never imports a tab, GLUE-9; same pattern as
 *     core/infra/tool-console-state.ts). Helm `locked: true` ignores it.
 *   - State pinned on globalThis so every separately bundled route shares one copy.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_BRAND,
  applyTenantOverride,
  brandCss,
  buildBrand,
  sanitizeSvg,
  validateBrandingConfig,
  type Brand,
} from '@core/kernel/branding-model';

export const BRANDING_DIR = '/etc/os-branding';
/** Where to read from: the chart's mount, or OS_BRANDING_DIR (a PATH only — local development; never SVG content). */
function defaultDir(): string {
  return process.env.OS_BRANDING_DIR || BRANDING_DIR;
}

export type LoadedBranding = {
  /** The Helm brand (before the tenant override). */
  brand: Brand;
  logo: string | null;
  favicon: string | null;
  warnings: string[];
};

type TenantBranding = { displayName?: unknown; accent?: unknown } | null;
type State = { dir: string; loaded: LoadedBranding | null; tenant: TenantBranding; warned: boolean; hydrate?: () => Promise<void> };
const KEY = Symbol.for('soa.kernel.branding');
function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  if (!g[KEY]) g[KEY] = { dir: defaultDir(), loaded: null, tenant: null, warned: false };
  return g[KEY]!;
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw e;
  }
}

/** Read + validate the mounted branding directory. Never throws: any problem is a warning + default. */
export function readBrandingDir(dir: string): LoadedBranding {
  const warnings: string[] = [];
  let raw: unknown = {};
  try {
    const text = readOptional(join(dir, 'branding.json'));
    if (text !== null && text.trim()) raw = JSON.parse(text);
  } catch (e) {
    warnings.push(`branding.json unreadable (${(e as Error).message}) — the built-in brand is used`);
    raw = {};
  }
  const { config, warnings: w } = validateBrandingConfig(raw);
  warnings.push(...w);
  const asset = (file: string): string | null => {
    let text: string | null = null;
    try {
      text = readOptional(join(dir, file));
    } catch (e) {
      warnings.push(`${file} unreadable (${(e as Error).message}) — ignored`);
      return null;
    }
    if (text === null || !text.trim()) return null;
    const r = sanitizeSvg(text);
    if (!r.ok) {
      warnings.push(`${file} rejected: ${r.reason} — the built-in ${file === 'logo.svg' ? 'logo' : 'icon'} is used`);
      return null;
    }
    return r.svg;
  };
  const logo = asset('logo.svg');
  const favicon = asset('favicon.svg');
  const brand = buildBrand(config, { logo, favicon });
  warnings.push(...brandCss(brand).warnings);
  return { brand, logo, favicon, warnings };
}

/** The Helm branding, read once per process. */
export function loadBranding(): LoadedBranding {
  const s = state();
  if (!s.loaded) {
    s.loaded = readBrandingDir(s.dir);
    if (s.loaded.warnings.length && !s.warned) {
      s.warned = true;
      for (const w of s.loaded.warnings) console.warn(`[branding] ${w}`);
    }
  }
  return s.loaded;
}

/** Called by the tenant settings store only (tabs/admin/lib/settings.ts) on hydrate / update / restore. */
export function publishTenantBranding(b: TenantBranding): void {
  state().tenant = b && typeof b === 'object' ? { displayName: b.displayName, accent: b.accent } : null;
}

/**
 * The tenant settings store registers its (fail-soft) hydrate here at import (tabs/admin/lib/settings.ts;
 * instrumentation.ts imports it at boot), so a door that renders the brand WITHOUT the root layout — the
 * mailer, /api/branding, the OAuth page — still sees the tenant override right after a pod restart.
 */
export function registerBrandHydrator(fn: (() => Promise<void>) | null): void {
  state().hydrate = fn ?? undefined;
}

/** The effective brand after the tenant settings have been read (or found unreachable). */
export async function hydratedBrand(): Promise<Brand> {
  const h = state().hydrate;
  if (h) {
    try {
      await h();
    } catch (e) {
      // The store is fail-soft by contract; if it ever throws, say so and show the Helm brand.
      console.warn(`[branding] tenant settings not readable (${(e as Error).message}) — the Helm brand is shown`);
    }
  }
  return currentBrand();
}

/** The effective brand: Helm, then the tenant override unless locked. */
export function currentBrand(): Brand {
  return applyTenantOverride(loadBranding().brand, state().tenant);
}

/** Helm `locked: true` — the tenant may not change the brand. */
export function brandingLocked(): boolean {
  return loadBranding().brand.locked;
}

/** The token override CSS for the layout's <style> ('' on a default install). */
export function currentBrandCss(): string {
  return brandCss(currentBrand()).css;
}

/** A sanitised custom asset, or null (the built-in one applies). */
export function brandAsset(kind: 'logo' | 'favicon'): string | null {
  const l = loadBranding();
  return kind === 'logo' ? l.logo : l.favicon;
}

export { DEFAULT_BRAND };

/** Headers of a served brand SVG: never a document that can run script, never sniffed as HTML. */
export const BRAND_SVG_HEADERS = {
  'Content-Type': 'image/svg+xml; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'public, max-age=300',
} as const;

/**
 * The response of /brand/logo.svg and /brand/favicon.svg. A missing favicon uses the custom logo; with no
 * custom asset at all, a redirect to the built-in lotus (`/icon.svg`, app/icon.svg).
 */
export function brandAssetResponse(kind: 'logo' | 'favicon'): Response {
  const svg = brandAsset(kind) ?? (kind === 'favicon' ? brandAsset('logo') : null);
  if (!svg) return new Response(null, { status: 307, headers: { Location: '/icon.svg', 'Cache-Control': 'no-store' } });
  return new Response(svg, { status: 200, headers: BRAND_SVG_HEADERS });
}

/** What /api/branding and the client hook see: the effective brand, no SVG bytes. */
export async function publicBrand(): Promise<Brand> {
  return hydratedBrand();
}

/** Test-only: point the loader at a fixture directory and forget the cache and tenant value. */
export function __setBrandingDirForTests(dir: string | null): void {
  const s = state();
  s.dir = dir ?? defaultDir();
  s.loaded = null;
  s.tenant = null;
  s.warned = false;
}
