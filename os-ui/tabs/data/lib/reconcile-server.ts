/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import 'server-only';
import { offlineMockAllowed, refuseOfflineMock } from '@core/kernel/offline-mock';
import { probeLanePresence, queryToolReachable, realTrino } from '@tabs/data/lib/build/live-clients';
import { laneFqn } from '@tabs/data/lib/store-fqn';
import { laneLayerStatesWith, type LaneStateCache, type LayerTableState } from '@tabs/data/lib/table-presence';
import type { Layer } from '@tabs/data/lib/dataset-schema';
import { listGovernedDatasets } from '@tabs/data/lib/store';
import { rematerializeDomainTableLive } from '@tabs/data/lib/publish-server';
import { reconcileDomainTables, type ReconcileReport } from '@tabs/data/lib/reconcile';
import { assetTarget } from '@tabs/data/lib/store-fqn';
import type { Dataset } from '@tabs/data/lib/dataset-schema';
import type { MaterializationVerifier, Principal } from '@tabs/data/lib/store';

/**
 * The server-boundary RECONCILE SWEEP: enumerate the promoted domain tables the operator
 * governs (optionally one domain), probe each physically, and re-materialize any that are
 * MISSING or STALE via the SAME stored-plan re-materialize as the Data tab. One entry point
 * for the governed route + the MCP verb, so the honest per-dataset report is identical on
 * both surfaces. Never throws into the caller for a per-dataset failure — the failure rides
 * in the report.
 *
 * The physical-existence probe (`verifyDomainTable`) is wired here. Reachability is checked
 * ONCE, up front, against the WRITE/Trino path the domain tables actually live in
 * (`queryToolReachable`) — NOT Cube's `/meta` (`liveDataReachable`), which is slow while a
 * CTAS-heavy sweep is reloading Cube's schema and would intermittently time out, flipping the
 * probe to a blanket "present" and SKIPPING a genuinely-missing table (the live
 * `gold_northpeak_service_cases` false-skip). On a reachable engine every table is probed for
 * REAL and the sweep fails CLOSED: a probe throw ⇒ treat as missing ⇒ repair (the
 * re-materialize is an idempotent CREATE-OR-REPLACE, guarded against a zero-row clobber). Only
 * a genuinely unreachable engine (true offline-mock — no domain schema exists) makes the sweep
 * a deliberate no-op, so the teaching mock never triggers a spurious re-materialize storm.
 */
export async function reconcileDomainTablesLive(
  operator: Principal,
  opts: { domain?: string } = {},
): Promise<ReconcileReport> {
  const engineLive = await queryToolReachable();
  // THE HONESTY GATE (2026-11-18). With the engine down the verifier below answers `true` for
  // every table, so the sweep reports "all present" having probed nothing — a fallback that
  // reports success, over the exact fact the sweep exists to establish. On a real deployment
  // that is refused; the teaching flow keeps the deliberate no-op, because on a laptop no domain
  // schema exists and a blanket "missing" would trigger a re-materialize storm.
  if (!engineLive && !offlineMockAllowed()) {
    refuseOfflineMock(
      'Cannot reconcile the promoted domain tables: the governed query path (query-tool \u2192 Trino) ' +
        'is unreachable, so no table can be probed. Nothing was re-materialized.',
    );
  }
  const verifyDomainTable: MaterializationVerifier = engineLive
    ? (fqn, principal) => realTrino().tableQueryable(fqn, principal)
    : async () => true;
  return reconcileDomainTables(
    operator,
    {
      governedDatasets: listGovernedDatasets,
      verifyDomainTable,
      rematerialize: (datasetId) => rematerializeDomainTableLive(datasetId, operator),
    },
    opts,
  );
}

/**
 * PROBE-BEFORE-CLAIM for the single-dataset DETAIL read (#96 honesty): a promoted dataset's
 * registry can say served (tier=asset, queryable, cube-ready) while the PHYSICAL domain table
 * has drifted away — so the detail route must never claim served without checking. Returns
 * `true` when the promoted dataset's domain gold table is MISSING (so the caller flags it
 * `domainTableStale` + surfaces the re-materialize affordance). Fail-SOFT: an un-promoted
 * dataset, or an unreachable engine (offline-mock), returns `false` (don't cry wolf) — only a
 * live, reachable engine that answers "table absent" flips it true. Single-read only — never
 * called per row in a list (it costs one governed probe query).
 */
export async function domainTableMissing(d: Dataset): Promise<boolean> {
  if (d.tier === 'dataset') return false; // not promoted — nothing is claimed served
  // Gate on the WRITE/Trino path the table lives in — NOT Cube's /meta, which is slow under
  // load and would falsely report "engine down" and hide a genuinely-missing table.
  if (!(await queryToolReachable())) return false; // engine unreachable / offline-mock: don't cry wolf
  const present = await realTrino().tableQueryable(assetTarget(d), d.domain).catch(() => true);
  return !present;
}

/** The process-wide lane-state cache (survives HMR, like the profile route's cache). */
const LANE_CACHE_KEY = Symbol.for('soa.data.laneStateCache');
function laneCache(): LaneStateCache {
  const g = globalThis as unknown as Record<symbol, LaneStateCache | undefined>;
  if (!g[LANE_CACHE_KEY]) g[LANE_CACHE_KEY] = new Map();
  return g[LANE_CACHE_KEY]!;
}

/**
 * READ-TIME layer state for the single-dataset DETAIL read (2026-11-29): the registry's
 * `versions.<layer>.built` says a layer WAS built; this asks the engine whether each built
 * layer's table in the OWNER's lane still exists, so a catalog that lost its entries shows
 * "missing, rebuild it" instead of a layer that looks built until a copy fails on it.
 *
 * Derived, never written back: the stored `built` flag stays the record of what was built (the
 * prior-layer gates, lineage and version history read it), and an engine answer can be
 * transient, so a probe must not rewrite the registry. Only a PERSONAL dataset's OWNER is probed
 * (a personal lane is readable by its owner alone). A GOVERNED dataset is served from its domain
 * copy (`domainTableMissing`) and may legitimately have no lane (seeded straight into the domain
 * schema); its lane source is checked where it matters, by the publish / re-materialize pre-flight.
 * Bounded: one overall deadline (`LANE_STATE_DEADLINE_MS`) and a short per-layer cache, so opening
 * a dataset never waits on a slow engine; a miss is "unknown" (`{}`), never "missing".
 */
export async function laneLayerStates(
  d: Dataset,
  user: { id: string; domains: string[] },
): Promise<Partial<Record<Layer, LayerTableState>>> {
  return laneLayerStatesWith(d, user, (layer) => laneFqn(d, layer), {
    reachable: queryToolReachable,
    probe: (fqns) => probeLanePresence(fqns, d.owner, user.domains),
    cache: laneCache(),
  });
}
