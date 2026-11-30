/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    The installation's browser-tab icon (configurable branding)
 * USER STORY: As a user I recognise my organisation's tab; as a security reviewer I know it can never run script.
 * ARCHITECTURE: Public (middleware.ts lets /brand/ through, without the page CSP). Same sanitising and
 *               headers as /brand/logo.svg; falls back to the custom logo, then to the built-in /icon.svg.
 */
import { brandAssetResponse } from '@core/kernel/branding';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return brandAssetResponse('favicon');
}
