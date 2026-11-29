/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import type { ExecuteIdentity } from '@core/infra/governed';
import { roleAtLeast } from '@core/kernel/session';
import { visibilityFor, type Dataset } from '@tabs/data/lib/dataset-schema';
import { applyApprovedPromotion, clearDomainTableStale, assertPromoteTargetFree, getDataset, requireDomainTableMaterialized, validatePromotion, type MaterializationVerifier, type Principal, type PromotionRequest } from '@tabs/data/lib/store';
import { publishPlan } from '@tabs/data/lib/transform';
import type { DataBuildReport } from '@tabs/data/lib/build/orchestrate';
import { presenceRefusal, TABLE_DENIED_CODE, type TablePresence } from '@tabs/data/lib/table-presence';
import { codedError } from '@core/kernel/server-message';

/**
 * The PHYSICAL PUBLISH behind a `dataset_promote` approval (T8). Approval IS the
 * action — and the action is now real: the promote adapter-set materializes
 * `assetTarget(d)` (`iceberg.<domain>.<layer>_<slug>`) with a governed CTAS from the
 * requester's built personal-lane table, pushes the compiled OPA bundle, and runs
 * the conformance gate. Two contracts are enforced HERE, not in the routes:
 *
 *   1. SEPARATION OF DUTIES — the CTAS runs as the APPROVING Builder's identity
 *      (never the requester's). The requester cannot self-materialize into the
 *      domain schema: a creator can't approve (role gate in `validatePromotion`),
 *      and the write floor in the query-tool guard requires builder+ anyway.
 *   2. HONESTY — the registry tier flips ONLY when the build report is ✓. A failed
 *      materialization returns the real Trino error and leaves the tier unchanged.
 *
 * Pure module: the server-only build runner is INJECTED (`deps.buildPromote`), so
 * the whole approval→publish→flip chain is unit-testable against fakes.
 */

/** The write bundle the promote build threads to the dbt-trino adapter. */
export type PublishWrite = {
  transformSql: string;
  schemaSql: string;
  identity: ExecuteIdentity;
  releaseSchema: string;
};

export type PublishDeps = {
  /** Run the `promote` adapter-set for the dataset (server-side: `buildStage`). */
  buildPromote(
    dataset: Dataset,
    principal: string,
    write: PublishWrite,
  ): Promise<DataBuildReport & { mode: string }>;
  /** FAIL-CLOSED (#96): an INDEPENDENT probe that the promoted DOMAIN table is
   *  queryable via the governed query path — run right before the tier flip, so a
   *  vacuous/mismatched build ✓ can't leak an un-materialized asset. Wired to the real
   *  Trino `tableQueryable` server-side; a test may inject a fake to prove the gate. */
  verifyDomainTable: MaterializationVerifier;
  /** PROMOTE-AS-VIEW (platform flag, default OFF): when true a NEW promote publishes a
   *  governed VIEW over the owner's personal lane instead of a physical CTAS copy. The
   *  server wires it from `promoteAsView()`; absent/false ⇒ today's table copy. Only NEW
   *  promotes read this — an already-promoted dataset keeps its recorded `domainArtifact`. */
  asView?: boolean;
  /** PRE-FLIGHT (2026-11-29): does the SOURCE table the publish copies from (the owner's built
   *  personal-lane layer) still exist? Asked through the governed path AS the acting identity —
   *  the server wires the real probe inside the same read-only promotion release the CTAS uses.
   *  Anything but `present` stops the publish BEFORE a single statement runs, so a catalog that
   *  lost the table answers "rebuild that layer", never a raw SCHEMA_NOT_FOUND from the CTAS. */
  probeSource(fqn: string, identity: ExecuteIdentity, releaseSchema: string): Promise<TablePresence>;
};

/** A publish refused before it ran (`code` is a coded server message when the source is missing/denied). */
export type PublishRefusal = { code?: string; params?: { layer: string } };

export type PublishOutcome =
  | {
      ok: true;
      fqn: string;
      mode: string;
      report: DataBuildReport;
      dataset: Dataset;
    }
  | ({ ok: false; fqn: string; mode?: string; report?: DataBuildReport; error: string } & PublishRefusal);

/**
 * The thrown, coded error of a publish refused BEFORE it ran (source layer table missing → 409,
 * unreadable → 403), or null for any other failure. MCP doors throw it so `structuredError` answers
 * the typed `{code: 'data.tableMissing', reason, hint}` instead of a raw engine message.
 */
export function publishRefusalError(out: { error: string } & PublishRefusal): Error | null {
  if (!out.code) return null;
  return codedError(out.code === TABLE_DENIED_CODE ? 403 : 409, out.error, out.code, out.params);
}

/** Probe the publish source; a refusal outcome when it is not there (null ⇒ go ahead). */
async function sourceRefusal(
  plan: { source: string; sourceSchema: string; target: string; layer: 'gold' | 'silver' },
  identity: ExecuteIdentity,
  deps: PublishDeps,
): Promise<({ ok: false; fqn: string; error: string } & PublishRefusal) | null> {
  const presence = await deps.probeSource(plan.source, identity, plan.sourceSchema);
  const refusal = presenceRefusal(presence, plan.layer);
  return refusal ? { ok: false, fqn: plan.target, ...refusal } : null;
}

/**
 * Validate → physically materialize → flip. Throws a DatasetError (with HTTP
 * status) for authorization/state failures — the same gates `applyApprovedPromotion`
 * enforces — and returns `{ ok: false }` with the real error when the PHYSICAL
 * build fails (tier untouched).
 */
export async function publishApprovedPromotion(
  req: PromotionRequest,
  approver: Principal,
  deps: PublishDeps,
): Promise<PublishOutcome> {
  // 1. Every promotion gate, WITHOUT flipping (tier/role/domain/transparency).
  validatePromotion(req, approver);

  // 1a. COLLISION GUARD (data-loss): if this dataset's `assetTarget` would land on a domain
  //     table an EXISTING promoted sibling already owns (name/slug collision), REJECT with a
  //     rename prompt (409). We never pin the physical slug — it also names the owner's
  //     personal-lane table, so mutating it would break the owner's own dataset + the demote
  //     round-trip. A unique target passes untouched.
  const d = assertPromoteTargetFree(req.datasetId);

  // 2. Compile the publish plan (source = the requester's personal-lane table). Under the
  //    promote-as-view flag this emits a governed VIEW over the personal lane instead of a
  //    physical CTAS copy — the read path (target FQN) is identical either way.
  const plan = publishPlan(d, { asView: deps.asView });

  // 3. The approver's identity — uid AND Trino session principal are the APPROVING
  //    Builder, so the write floor, the OPA read governance inside the CTAS and the
  //    Trino audit trail all name the approver (separation of duties).
  const identity: ExecuteIdentity = {
    principal: approver.id,
    uid: approver.id,
    domains: approver.domains,
    role: approver.role,
  };

  // 3a. PRE-FLIGHT: the source layer table must exist (and be readable) before anything runs —
  //     no OPA push, no schema DDL, no CTAS. Missing ⇒ the coded "rebuild that layer" refusal.
  const refused = await sourceRefusal(plan, identity, deps);
  if (refused) return refused;

  // 4. Build against the POST-promotion view of the dataset (tier/visibility/grants
  //    as the request defines them) so the policy adapter compiles + pushes the
  //    PROMOTED FQN's governance — the registry itself is not touched yet.
  const preview: Dataset = {
    ...d,
    tier: 'asset',
    visibility: visibilityFor('asset', req.visibility),
    grants: req.grants,
  };
  const report = await deps.buildPromote(preview, approver.id, {
    transformSql: plan.sql,
    schemaSql: plan.schemaSql,
    identity,
    releaseSchema: plan.sourceSchema,
  });

  // 5. HONESTY: a failed materialization/probe/policy row leaves the tier unchanged.
  if (!report.ok) {
    const failed = report.rows.find((r) => r.status === 'fail');
    return {
      ok: false,
      fqn: plan.target,
      mode: report.mode,
      report,
      error: failed?.error ?? 'the physical publish did not pass',
    };
  }

  // 6. FAIL-CLOSED (#96): re-probe the EXACT domain target independently of the build
  //    report — a promotion never flips while the gold lives only in `personal_<owner>`
  //    (the Northpeak gap). Throws 502 (tier untouched) if the domain table is absent.
  await requireDomainTableMaterialized(plan.target, approver, deps.verifyDomainTable);

  // 7. ✓ only: flip the registry tier (re-validates; 409 on a concurrent flip). Record the
  //    artifact kind (view vs table) so demote/reconcile pick the right path.
  const dataset = applyApprovedPromotion(req, approver, plan.artifact);

  return { ok: true, fqn: plan.target, mode: report.mode, report, dataset };
}

export type RematerializeOutcome =
  | { ok: true; fqn: string; mode: string; report: DataBuildReport; dataset: Dataset }
  | ({ ok: false; fqn: string; mode?: string; report?: DataBuildReport; error: string } & PublishRefusal);

/**
 * RE-MATERIALIZE an ALREADY-PROMOTED dataset's governed domain table (the Northpeak fix).
 * When a promoted dataset's Gold is rebuilt, the domain copy (`iceberg.<domain>.gold_<slug>`
 * — the FQN Cube + every consumer reads) drifts to a PRIOR snapshot (`domainTableStale`). This
 * re-runs the SAME publish CTAS the original approval ran (source = the owner's freshly-rebuilt
 * personal-lane Gold → target = the domain schema), re-probes the domain table, and CLEARS the
 * stale flag on ✓. It NEVER flips a tier (the dataset is already an asset/product) and NEVER
 * touches an un-promoted dataset (409). Same identity contract as promotion: the CTAS runs AS
 * the operator (Builder+ — the domain-schema write floor). Idempotent: refreshing an in-sync
 * table is a harmless CREATE OR REPLACE. HONEST: a failed build leaves the flag set + the real error.
 */
export async function rematerializeDomainTable(
  datasetId: string,
  operator: Principal,
  deps: PublishDeps,
): Promise<RematerializeOutcome> {
  // Read AS the operator (canView), then require an already-promoted dataset.
  const d = getDataset(datasetId, operator);
  if (d.tier === 'dataset') {
    return { ok: false, fqn: '', error: 'This dataset is not promoted — nothing to re-materialize' };
  }
  // PROMOTE-AS-VIEW: a view is a live pass-through to the owner's personal lane — it can NEVER
  // drift, so a re-materialize is a NO-OP (there is no CTAS to re-run). Report ok against the
  // existing domain FQN (the view). This is what makes reconcile a no-op for view-promoted
  // datasets while the CTAS heal below still runs for legacy table-promoted ones.
  if (d.domainArtifact === 'view') {
    const report: DataBuildReport = { ok: true, rows: [], skipped: [] };
    return { ok: true, fqn: publishPlan(d, { asView: true }).target, mode: 'view', report, dataset: d };
  }
  // Domain-schema write floor (separation of duties, same as promotion): only a Builder+
  // may re-run a CTAS into the governed domain schema. A creator's rebuild leaves it STALE.
  if (!roleAtLeast(operator.role, 'builder')) {
    return { ok: false, fqn: '', error: 'Re-materializing the domain table requires a Builder — the rebuild is flagged stale until a Builder re-promotes it' };
  }

  const plan = publishPlan(d);
  const identity: ExecuteIdentity = {
    principal: operator.id,
    uid: operator.id,
    domains: operator.domains,
    role: operator.role,
  };
  // PRE-FLIGHT (same as promotion): never run the CTAS over a source table that is gone.
  const refused = await sourceRefusal(plan, identity, deps);
  if (refused) return refused;
  const report = await deps.buildPromote(d, operator.id, {
    transformSql: plan.sql,
    schemaSql: plan.schemaSql,
    identity,
    releaseSchema: plan.sourceSchema,
  });
  if (!report.ok) {
    const failed = report.rows.find((r) => r.status === 'fail');
    return { ok: false, fqn: plan.target, mode: report.mode, report, error: failed?.error ?? 'the re-materialization did not pass' };
  }

  // FAIL-CLOSED: re-probe the exact domain target independently before clearing STALE.
  await requireDomainTableMaterialized(plan.target, operator, deps.verifyDomainTable);

  // ✓: the domain table now holds the rebuilt data → clear the stale marker.
  const dataset = clearDomainTableStale(datasetId, operator);
  return { ok: true, fqn: plan.target, mode: report.mode, report, dataset };
}
