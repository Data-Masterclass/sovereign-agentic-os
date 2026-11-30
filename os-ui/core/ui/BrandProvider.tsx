/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    Configurable branding — the client side (`useBrand()`, wordmark, attribution)
 * USER STORY: As a user I see my organisation's name and logo on sign-in and in the sidebar, and every
 *             translated sentence that names the product uses that name.
 * ARCHITECTURE:
 *   - The root layout reads the effective brand on the server (core/kernel/branding.ts) and hands it to
 *     <BrandProvider>; client components read it with `useBrand()` — no fetch, no flash of the old name.
 *     Outside a provider (a unit-rendered component) the built-in brand applies.
 *   - <BrandMark> is the one wordmark: the built-in split "Sovereign Agentic OS" by default, the plain
 *     product name under a custom brand. <BrandLogoSrc> picks the lotus or /brand/logo.svg — a custom
 *     logo REPLACES the lotus, it is never recoloured (TRADEMARKS.md). The SVG is only ever an <img src>.
 *   - <BrandAttribution> is the fixed "Built on Sovereign Agentic OS" line under a custom brand. It is
 *     not configurable and not hideable (design 2026-11-30); it stays English on purpose (a fixed mark).
 */
'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { ATTRIBUTION, DEFAULT_BRAND, type Brand } from '@core/kernel/branding-model';

const BrandContext = createContext<Brand>(DEFAULT_BRAND);

export function BrandProvider({ brand, children }: { brand: Brand; children: ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

/** The effective brand (Helm, then the tenant override). */
export function useBrand(): Brand {
  return useContext(BrandContext);
}

/** The product wordmark: the built-in split mark, or the custom name as plain text. */
export function BrandMark() {
  const brand = useBrand();
  if (brand.productName === DEFAULT_BRAND.productName) {
    return (
      <>
        Sovereign <span className="accent">Agentic</span> OS
      </>
    );
  }
  return <>{brand.productName}</>;
}

/** The logo URL: the custom (sanitised, sandboxed) one, else the given built-in lotus. */
export function brandLogoSrc(brand: Brand, builtIn: string): string {
  return brand.hasLogo ? '/brand/logo.svg' : builtIn;
}

/** The fixed attribution under a custom brand; nothing on the built-in brand. */
export function BrandAttribution({ className }: { className?: string }) {
  const brand = useBrand();
  if (!brand.custom) return null;
  return (
    <div className={className ?? 'brand-attribution'} data-testid="brand-attribution">
      {ATTRIBUTION /* i18n-ignore: a fixed attribution mark, never translated or configured */}
    </div>
  );
}
