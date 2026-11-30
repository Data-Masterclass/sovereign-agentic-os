/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    The effective brand, read-only (configurable branding)
 * USER STORY: As the Tenant settings screen I need to know the brand in force and whether Helm locked it.
 * ARCHITECTURE: Public and read-only (the sign-in page shows the brand before anyone signs in): names,
 *               flags and colours only, never SVG bytes. Writes go through Platform → Tenant settings.
 */
import { NextResponse } from 'next/server';
import { publicBrand } from '@core/kernel/branding';
// Registers the tenant-settings hydrator (core/kernel/branding.ts) even in a process that has rendered nothing yet.
import '@tabs/admin/lib/settings';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return NextResponse.json(await publicBrand(), { headers: { 'Cache-Control': 'no-store' } });
}
