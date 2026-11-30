/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    The installation's logo (configurable branding)
 * USER STORY: As a user I see my organisation's logo; as a security reviewer I know it can never run script.
 * ARCHITECTURE: Public (middleware.ts lets /brand/ through, without the page CSP). The SVG was sanitised at
 *               load (core/kernel/branding.ts) and is served only here, under a sandbox CSP + nosniff, and
 *               used via <img src> — never inlined into the DOM.
 */
import { brandAssetResponse } from '@core/kernel/branding';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return brandAssetResponse('logo');
}
