/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    Configurable branding — the pure model
 * USER STORY: As an operator I give the installation its own name, logo, login text and colours in the
 *             Helm values (`osUI.branding`). Whatever I type, the result is safe (no script in a logo, no
 *             CSS injection) and legible (text keeps WCAG contrast); with nothing set, nothing changes.
 * ARCHITECTURE:
 *   - Pure and import-free, so the server loader (core/kernel/branding.ts), the client hook
 *     (core/ui/BrandProvider.tsx) and the tests share one definition. No fs, no env.
 *   - `validateBrandingConfig` drops each invalid field WITH a warning and keeps the rest; it never
 *     throws. `buildBrand` turns the config into the effective `Brand` (defaults filled in).
 *   - `sanitizeSvg` is a REJECTING check, not a rewriter: a logo with anything active or external in it
 *     is refused as a whole and the default is used. The SVG is never inlined into a page anyway — it is
 *     served by /brand/logo.svg under a sandbox CSP and used via <img src> (design 2026-11-30).
 *   - `brandCss` emits token overrides for :root, [data-theme='dark'] and the always-dark sidebar, derived
 *     from primary + accent, with contrast enforced (`ensureContrast`). Empty when no colour is set, so a
 *     default install renders byte-identical CSS. Output is hex/rgb only — it cannot close the <style>.
 *   - Tenant override (`applyTenantOverride`): displayName + accent from Platform → Tenant settings, unless
 *     Helm says `locked`. The legacy stored defaults count as unset.
 */

export const DEFAULT_PRODUCT_NAME = 'Sovereign Agentic OS';
/** The fixed attribution under a custom brand (TRADEMARKS.md nominative use). Never configurable. */
export const ATTRIBUTION = 'Built on Sovereign Agentic OS';

export const BRAND_LIMITS = {
  productName: 64,
  shortName: 32,
  tagline: 96,
  loginText: 280,
  svgBytes: 64 * 1024,
} as const;

/** What tenant settings stored before branding took effect (tabs/admin/lib/settings.ts defaults). */
export const LEGACY_TENANT_DEFAULTS = { displayName: DEFAULT_PRODUCT_NAME, accent: '#2aa39b' } as const;

type Pair = { light?: string; dark?: string };
export type BrandingConfig = {
  productName?: string;
  shortName?: string;
  tagline?: string;
  loginText?: string;
  colors?: { primary?: Pair; accent?: Pair };
  locked?: boolean;
};

export type ColorPair = { light: string | null; dark: string | null };
export type Brand = {
  productName: string;
  shortName: string;
  /** The line under the wordmark. Default: the vendor line; under a custom name: only what was set. */
  tagline: string;
  /** Replaces the sign-in sub line when set (operator text, shown as is in every language). */
  loginText: string;
  /** A custom name or logo: the attribution line shows and the split wordmark is replaced. */
  custom: boolean;
  hasLogo: boolean;
  hasFavicon: boolean;
  colors: { primary: ColorPair; accent: ColorPair };
  locked: boolean;
};

export const DEFAULT_BRAND: Brand = Object.freeze({
  productName: DEFAULT_PRODUCT_NAME,
  shortName: 'Sovereign OS',
  tagline: 'Data Masterclass',
  loginText: '',
  custom: false,
  hasLogo: false,
  hasFavicon: false,
  colors: { primary: { light: null, dark: null }, accent: { light: null, dark: null } },
  locked: false,
}) as Brand;

const HEX = /^#[0-9a-fA-F]{6}$/;
export function isHex(v: unknown): v is string {
  return typeof v === 'string' && HEX.test(v);
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Validate the mounted `branding.json`. Invalid fields are dropped with a warning; never throws. */
export function validateBrandingConfig(raw: unknown): { config: BrandingConfig; warnings: string[] } {
  const warnings: string[] = [];
  const config: BrandingConfig = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { config, warnings };
  const r = raw as Record<string, unknown>;
  for (const key of ['productName', 'shortName', 'tagline', 'loginText'] as const) {
    const v = r[key];
    if (v === undefined || v === null || v === '') continue;
    const max = BRAND_LIMITS[key];
    if (typeof v !== 'string') warnings.push(`${key}: not a string — ignored`);
    else if (v.length > max) warnings.push(`${key}: longer than ${max} characters — ignored`);
    else if (key !== 'loginText' && CONTROL.test(v)) warnings.push(`${key}: contains control characters — ignored`);
    else if (v.trim()) config[key] = v.trim();
  }
  if (r.locked === true) config.locked = true;
  const colors = r.colors;
  if (colors && typeof colors === 'object') {
    for (const role of ['primary', 'accent'] as const) {
      const pair = (colors as Record<string, unknown>)[role];
      if (!pair || typeof pair !== 'object') continue;
      for (const mode of ['light', 'dark'] as const) {
        const v = (pair as Record<string, unknown>)[mode];
        if (v === undefined || v === null || v === '') continue;
        if (!isHex(v)) {
          warnings.push(`colors.${role}.${mode}: ${JSON.stringify(v)} is not a #rrggbb colour — ignored`);
          continue;
        }
        config.colors ??= {};
        (config.colors[role] ??= {})[mode] = v.toLowerCase();
      }
    }
  }
  return { config, warnings };
}

/** The effective brand from a validated config and which (sanitised) assets exist. */
export function buildBrand(config: BrandingConfig, assets: { logo: string | null; favicon: string | null }): Brand {
  const named = !!config.productName && config.productName !== DEFAULT_PRODUCT_NAME;
  const hasLogo = !!assets.logo;
  const custom = named || hasLogo;
  const productName = config.productName ?? DEFAULT_PRODUCT_NAME;
  const pair = (p?: Pair): ColorPair => ({ light: p?.light ?? null, dark: p?.dark ?? null });
  const brand: Brand = {
    productName,
    shortName: config.shortName ?? (named ? productName : DEFAULT_BRAND.shortName),
    tagline: config.tagline ?? (custom ? '' : DEFAULT_BRAND.tagline),
    loginText: config.loginText ?? '',
    custom,
    hasLogo,
    hasFavicon: !!assets.favicon,
    colors: { primary: pair(config.colors?.primary), accent: pair(config.colors?.accent) },
    locked: config.locked === true,
  };
  return brand;
}

/** Tenant settings (Platform → Tenant settings) on top of the Helm brand, unless Helm locked it. */
export function applyTenantOverride(brand: Brand, tenant: { displayName?: unknown; accent?: unknown } | null | undefined): Brand {
  if (!tenant || brand.locked) return brand;
  let next = brand;
  const name = typeof tenant.displayName === 'string' ? tenant.displayName.trim() : '';
  if (name && name !== LEGACY_TENANT_DEFAULTS.displayName && name.length <= BRAND_LIMITS.productName && !CONTROL.test(name) && name !== brand.productName) {
    const shortFollows = brand.shortName === brand.productName || !brand.custom;
    next = { ...next, productName: name, shortName: shortFollows ? name : brand.shortName, custom: true, tagline: brand.custom ? brand.tagline : '' };
  }
  const accent = tenant.accent;
  if (isHex(accent) && accent.toLowerCase() !== LEGACY_TENANT_DEFAULTS.accent) {
    const a = accent.toLowerCase();
    next = { ...next, colors: { ...next.colors, accent: { light: a, dark: a } } };
  }
  return next;
}

// ---- SVG sanitiser (rejecting) ------------------------------------------------------------------

/** Decode numeric character references so `jav&#x61;script:` cannot slip past the checks. */
function decodeRefs(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) % 0x110000))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d) % 0x110000));
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
/**
 * The static SVG elements a logo may use (local names, lower case). An ALLOWLIST: anything else — script,
 * foreignObject, iframe, a, image, feImage, animation, switch, any element of another namespace — is refused.
 */
const SVG_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'metadata', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line',
  'polyline', 'polygon', 'text', 'tspan', 'textpath', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask',
  'pattern', 'marker', 'style', 'filter', 'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite',
  'feconvolvematrix', 'fediffuselighting', 'fedisplacementmap', 'fedistantlight', 'fedropshadow', 'feflood', 'fefunca',
  'fefuncb', 'fefuncg', 'fefuncr', 'fegaussianblur', 'femerge', 'femergenode', 'femorphology', 'feoffset',
  'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile', 'feturbulence',
]);

export function sanitizeSvg(svg: unknown): { ok: true; svg: string } | { ok: false; reason: string } {
  if (typeof svg !== 'string' || !svg.trim()) return { ok: false, reason: 'empty' };
  if (new TextEncoder().encode(svg).length > BRAND_LIMITS.svgBytes) return { ok: false, reason: `larger than ${BRAND_LIMITS.svgBytes} bytes` };
  const s = decodeRefs(svg).replace(/\s+/g, ' ');
  const lower = s.toLowerCase();
  if (!/<\s*(?:svg:)?svg[\s>]/.test(lower)) return { ok: false, reason: 'not an SVG document' };
  if (/<!entity|<!doctype/.test(lower)) return { ok: false, reason: 'DOCTYPE/ENTITY declarations are not allowed' };
  // CSS escapes (`u\72l(`) — and backslashes generally — have no place in a logo: they only serve to hide a URL.
  if (s.includes('\\')) return { ok: false, reason: 'backslash escapes are not allowed' };
  // Namespaces: only SVG (default or `svg:`) and XLink. Any other (XHTML, a custom prefix bound to anything
  // else) is how script and frames get in under an innocent-looking prefix.
  for (const m of s.matchAll(/\bxmlns(?::([\w.-]+))?\s*=\s*(["'])(.*?)\2/gi)) {
    const prefix = (m[1] ?? '').toLowerCase();
    const uri = m[3].trim();
    const ok = prefix === '' || prefix === 'svg' ? uri === SVG_NS : prefix === 'xlink' && uri === XLINK_NS;
    if (!ok) return { ok: false, reason: `namespace ${prefix ? `xmlns:${prefix}` : 'xmlns'}="${uri.slice(0, 60)}" is not allowed` };
  }
  // Every element is an allowlisted SVG element, unprefixed or `svg:`-prefixed — whatever the prefix is bound to.
  for (const m of s.matchAll(/<\s*\/?\s*([^\s/>!?]+)/g)) {
    const name = m[1].toLowerCase();
    const colon = name.indexOf(':');
    const prefix = colon >= 0 ? name.slice(0, colon) : '';
    const local = colon >= 0 ? name.slice(colon + 1) : name;
    if (prefix && prefix !== 'svg') return { ok: false, reason: `<${m[1]}> is not allowed (only SVG elements)` };
    if (!SVG_ELEMENTS.has(local)) return { ok: false, reason: `<${m[1]}> is not allowed` };
  }
  if (/[\s/"']on[a-z]+\s*=/.test(lower)) return { ok: false, reason: 'event handler attributes (on*=) are not allowed' };
  const compact = lower.replace(/\s+/g, '');
  if (/javascript:|vbscript:|data:text\/html/.test(compact)) return { ok: false, reason: 'script URLs are not allowed' };
  if (/@import|image-set\(|expression\(/.test(compact)) return { ok: false, reason: 'CSS @import, image-set() and expression() are not allowed' };
  // Any href / xlink:href / src (whatever its prefix) must be an internal fragment (#id); url(...) likewise.
  for (const m of s.matchAll(/(?:[\w.-]+:)?(?:href|src)\s*=\s*(["'])(.*?)\1/gi)) {
    if (!m[2].trim().startsWith('#')) return { ok: false, reason: `external reference ${JSON.stringify(m[2].slice(0, 60))} is not allowed` };
  }
  for (const m of s.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)) {
    if (!m[2].trim().startsWith('#')) return { ok: false, reason: 'external url() is not allowed' };
  }
  return { ok: true, svg };
}

// ---- colour maths --------------------------------------------------------------------------------

type RGB = [number, number, number];
function rgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hex([r, g, b]: RGB): string {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}
function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return hex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}
function luminance(h: string): number {
  const [r, g, b] = rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG 2.x contrast ratio of two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Move `color` towards black (light bg) or white (dark bg) until it reaches `min` against `bg`. */
export function ensureContrast(color: string, bg: string, min: number): { color: string; adjusted: boolean } {
  if (contrastRatio(color, bg) >= min) return { color, adjusted: false };
  const target = luminance(bg) > 0.5 ? '#000000' : '#ffffff';
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mix(color, target, t);
    if (contrastRatio(c, bg) >= min) return { color: c, adjusted: true };
  }
  return { color: target, adjusted: true };
}
function rgba(h: string, a: number): string {
  const [r, g, b] = rgb(h);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

const LIGHT_BG = '#ffffff';
const DARK_BG = '#0c0b0d';
const INK = '#20160a';

function primaryTokens(p: string, bg: string, mode: string, warnings: string[]): string[] {
  const textBase = bg === LIGHT_BG ? mix(p, '#000000', 0.3) : mix(p, '#ffffff', 0.35);
  const text = ensureContrast(textBase, bg, 4.5);
  if (text.adjusted) warnings.push(`branding: primary ${p} gives brand text a contrast below 4.5:1 on the ${mode} background — a ${bg === LIGHT_BG ? 'darker' : 'lighter'} shade ${text.color} is used for text`);
  // Text on a primary surface: the built-in near-black ink, or white when that does not reach 3:1.
  const inkOn = (surface: string): string => {
    if (contrastRatio(INK, surface) >= 3) return INK;
    const on = contrastRatio('#ffffff', surface) >= contrastRatio(INK, surface) ? '#ffffff' : INK;
    if (contrastRatio(on, surface) < 3) warnings.push(`branding: no button text reaches a 3:1 contrast on primary ${surface}`);
    return on;
  };
  const light = mix(p, '#ffffff', 0.35);
  const on = inkOn(p);
  return [
    `--gold:${p}`,
    `--gold-light:${light}`,
    `--gold-deep:${mix(p, '#000000', 0.2)}`,
    `--gold-text:${text.color}`,
    `--gold-soft:${rgba(p, 0.12)}`,
    `--gold-line:${rgba(p, 0.32)}`,
    `--on-gold:${on}`,
    // The domain picker and badges put text on --gold-light / --gold.
    `--on-gold-ink:${inkOnBoth(p, light)}`,
    // Unset by default (each rule falls back to its own near-black); set only under a brand.
    `--on-gold-text:${inkOnBoth(p, light)}`,
  ];
}
/** Ink for text that sits on --gold AND --gold-light: the built-in ink when it reads on both, else the better one. */
function inkOnBoth(a: string, b: string): string {
  const worst = (c: string) => Math.min(contrastRatio(c, a), contrastRatio(c, b));
  return worst(INK) >= 3 || worst(INK) >= worst('#ffffff') ? INK : '#ffffff';
}
function accentTokens(a: string): string[] {
  return [`--teal:${a}`, `--teal-dim:${mix(a, '#000000', 0.25)}`];
}

/** The token override <style> body. '' when no colour is set (a default install is unchanged). */
export function brandCss(brand: Brand): { css: string; warnings: string[] } {
  const warnings: string[] = [];
  const { primary, accent } = brand.colors;
  if (!primary.light && !primary.dark && !accent.light && !accent.dark) return { css: '', warnings };
  const pLight = primary.light ?? primary.dark;
  const pDark = primary.dark ?? primary.light;
  const aLight = accent.light ?? accent.dark;
  const aDark = accent.dark ?? accent.light;
  const root: string[] = [];
  const dark: string[] = [];
  if (pLight) root.push(...primaryTokens(pLight, LIGHT_BG, 'light', warnings));
  if (pDark) dark.push(...primaryTokens(pDark, DARK_BG, 'dark', warnings));
  if (aLight) root.push(...accentTokens(aLight));
  if (aDark) dark.push(...accentTokens(aDark));
  if (aDark) root.push(`--teal-on-dark:${aDark}`);
  const rule = (sel: string, decls: string[]) => (decls.length ? `${sel}{${decls.join(';')}}` : '');
  // The sidebar and topbar are always dark (tokens-base.css), so they take the dark set in both themes.
  const css = [rule(':root', root), rule(":root[data-theme='dark'],[data-theme='dark']", dark), rule('.sidebar,.topbar', dark)].join('');
  return { css, warnings: [...new Set(warnings)] };
}

/** A header value must be a ByteString (an em-dash once turned every 401 into a 500): ASCII only, no quotes. */
export function asciiSafe(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/["\\]/g, '')
    .trim();
}
