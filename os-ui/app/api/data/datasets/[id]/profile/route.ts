/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import { NextResponse } from 'next/server';
import { withRoute } from '@core/kernel/route-server';
import type { CurrentUser } from '@core/kernel/auth';
import { requirePrincipal } from '@tabs/data/lib/server';
import { getDataset } from '@tabs/data/lib/store';
import { builtLayerFqn } from '@tabs/data/lib/store';
import { queryRun } from '@core/infra/governed';
import { routeFor } from '@core/infra/trino-source';
import type { Layer } from '@tabs/data/lib/index';
import { viewRefusalForError } from '@tabs/data/lib/table-presence';
import {
  assembleProfile,
  parseDescribe,
  previewSql,
  sampledSource,
  statsSql,
  topValuesSql,
  LIVE_PROFILE_SAMPLE_ROWS,
  type Profile,
  type ProfileColumn,
} from '@tabs/data/lib/profile';

export const dynamic = 'force-dynamic';

const LAYERS: Layer[] = ['bronze', 'silver', 'gold'];
// Cap the top-values fan-out (one table scan per column) so a very wide table
// stays cheap — stats + preview always run; top values just degrade to empty.
const MAX_TOPVALUE_COLUMNS = 40;

/** Per-version profile cache — cheap, in-process, keyed on the version's own
 *  updatedAt so a rebuild invalidates it automatically. Survives HMR via a global
 *  symbol (mirrors the store's global-cache pattern). Re-open is instant; `?refresh=1`
 *  forces a recompute. */
type CacheState = { map: Map<string, Profile> };
const CACHE_KEY = Symbol.for('soa.data.profileCache');
function cache(): Map<string, Profile> {
  const g = globalThis as unknown as Record<symbol, CacheState | undefined>;
  if (!g[CACHE_KEY]) g[CACHE_KEY] = { map: new Map() };
  return g[CACHE_KEY]!.map;
}

/**
 * Profile ONE built medallion version of a dataset (Explore stage). The profiling
 * SQL is GENERATED here and run through the SAME governed `queryRun` an agent/panel
 * uses, so the caller's principal reaches Trino's OPA plugin: a user without view
 * rights is refused by the registry (403) before any SQL, and a user with column
 * masks sees masked stats — masking is preserved because we never touch Trino
 * directly. Anonymous callers get 401 (requirePrincipal).
 */
export const GET = withRoute<{ id: string }>(async ({ user, params, req }) => {
  const { id } = params;
  const dataset = getDataset(id, user); // 403 for a non-viewer (canView guard)

  const url = new URL(req.url);
  const requested = url.searchParams.get('layer') as Layer | null;
  const refresh = url.searchParams.get('refresh') === '1';

  // The layer to profile: an explicit built layer, else the furthest built one.
  const built = LAYERS.filter((l) => dataset.versions[l].built);
  const layer = requested && built.includes(requested) ? requested : built[built.length - 1];
  if (!layer) {
    return NextResponse.json({
      datasetId: id,
      name: dataset.name,
      available: false,
      reason: 'Nothing built yet — bring in a Bronze version first.',
    });
  }

  // Tier-aware: a private dataset lives in the owner's personal_<uid> lane (read AS
  // the owner); a governed asset in its (sanitized) domain schema. Same resolver as
  // the preview surface — fixes both the personal PERMISSION_DENIED and a hyphenated
  // domain SYNTAX_ERROR (domainSchema normalizes it).
  const resolved = builtLayerFqn(dataset, user, layer);
  const fqn = resolved?.fqn ?? '';
  const stamp = dataset.versions[layer].updatedAt ?? dataset.version;
  const key = `${id}:${layer}:${stamp}`;

  if (!refresh) {
    const hit = cache().get(key);
    if (hit) return NextResponse.json({ datasetId: id, name: dataset.name, available: true, cached: true, ...hit });
  }

  // The principal Trino's OPA plugin governs row/column on — the OWNER for a personal
  // dataset (personal_<uid> ownership), else the caller's domain. NEVER from the body.
  const principal = resolved?.principal ?? (user.domains[0] ?? user.id);
  const route = routeFor(user, 'data-profile', dataset.domain);

  let columns: ProfileColumn[];
  try {
    const describe = await queryRun(`describe ${fqn}`, principal, route);
    columns = parseDescribe(describe);
  } catch (e) {
    // The registry knows this version, but its physical table isn't queryable. Answer calmly
    // rather than 5xx, and say WHICH case it is (never the raw engine text for these):
    //   missing, personal dataset (its lane)   -> the coded "rebuild the layer";
    //   missing, governed dataset (domain copy) -> the coded "re-materialize the domain copy";
    //   denied (PERMISSION_DENIED)              -> the coded "no read access";
    //   anything else, or a connected table     -> the engine's own message.
    const refusal = viewRefusalForError(e, fqn, layer, dataset);
    return NextResponse.json({
      datasetId: id,
      name: dataset.name,
      layer,
      fqn,
      available: false,
      ...(refusal
        ? { layerState: refusal.state, target: refusal.target, code: refusal.code, params: refusal.params, reason: refusal.error }
        : { reason: `This ${layer} version isn't queryable yet (${(e as Error).message}).` }),
    });
  }

  // HONEST SAMPLING for a LIVE connected table (lakehouse-import-exposure.md): a federated
  // external table can be petabyte-scale, so the stats/top-values scans run over a BOUNDED
  // sample subquery (not the whole table) and the result is labeled "sampled, approximate".
  // The preview is already LIMIT-bounded. Non-connected datasets are unchanged (whole table).
  const isLiveConnected = dataset.connected?.mode === 'live';
  const statsFrom = isLiveConnected ? sampledSource(fqn) : fqn;

  const statsRes = await queryRun(statsSql(statsFrom, columns), principal, route);
  const previewRes = await queryRun(previewSql(fqn, 50), principal, route);
  // Top values are best-effort: a wide table or a heavy scan must not fail the
  // whole profile (the count + null% acceptance rides on stats/preview).
  let topRes = null;
  if (columns.length > 0 && columns.length <= MAX_TOPVALUE_COLUMNS) {
    const sql = topValuesSql(statsFrom, columns, 5);
    if (sql) {
      try {
        topRes = await queryRun(sql, principal, route);
      } catch {
        topRes = null;
      }
    }
  }

  const profile = assembleProfile({
    fqn,
    layer,
    columns,
    statsRes,
    topRes,
    previewRes,
    ...(isLiveConnected ? { sampledRows: LIVE_PROFILE_SAMPLE_ROWS } : {}),
  });
  cache().set(key, profile);
  return NextResponse.json({ datasetId: id, name: dataset.name, available: true, cached: false, ...profile });
}, { gate: requirePrincipal as () => Promise<CurrentUser> });
