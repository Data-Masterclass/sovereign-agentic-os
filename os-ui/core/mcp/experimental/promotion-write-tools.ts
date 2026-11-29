/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import 'server-only';
import type { CurrentUser } from '@core/kernel/auth';
import type { McpTool, JsonSchema } from '@core/mcp/server';
import {
  P, mcpToken, fail, str, num, bool, strArr, slug, rand, defaultGoLive,
  colDocs, mapSteps, mapRules, mapActors, normFiles,
  type Principal,
} from '@core/mcp/write-common';

// --- Governed lib functions (the EXACT same the UI + /api routes call) ---------
import {
  createDataset,
  buildVersion,
  setDocs as setDatasetDocs,
  requestPromotion as requestDatasetPromotion,
  getDataset,
  archiveDataset,
  deleteDataset,
  defineMeasure,
  buildGoldJoin as commitGoldJoin,
  addCheck,
  builtLayerFqn,
  type PromotionRequest,
} from '@tabs/data/lib/store';
import { runQualityChecks } from '@tabs/data/lib/dq-run';
import { DATA_CHECK_RULES, type DataCheckRule } from '@tabs/data/lib/index';
import { queryRun } from '@core/infra/governed';
import { publishPromotionLive, publishRefusalError } from '@tabs/data/lib/publish-server';
import { enqueue, getApproval, decide, listApprovals, refreshApprovalFromMirror } from '@core/policy/approvals';
import { canApprove } from '@core/policy/roles';
import { canBuildStage, canPassThrough, stageArtifact } from '@tabs/data/lib/panels';
import { ingestAndRegisterBronze } from '@tabs/data/lib/ingest';
import { buildStage, commitLayerVersion } from '@tabs/data/lib/build/server';
import {
  silverPlan,
  goldJoinPlan,
  goldMeasureToModel,
  CAST_TYPES,
  type TransformOp,
  type ResolvedJoin,
  type GoldDimension,
  type GoldMeasure,
  type JoinType,
} from '@tabs/data/lib/transform';
import { assetTarget } from '@tabs/data/lib/store-fqn';
import type { ExecuteIdentity } from '@core/infra/governed';
import type { Layer, Quality, DataVisibility, Grant, ColumnDoc, DatasetUpstream } from '@tabs/data/lib/index';
import { measureFromForm, measureMember, type MetricForm, type GuidedFilter, type GuidedWindow } from '@tabs/metrics/lib/model';
import type { MeasureType } from '@tabs/data/lib/metrics';
import { buildMetric } from '@tabs/metrics/lib/build/server';
import { exploreMetric } from '@tabs/metrics/lib/build/explore-server';
import type { Granularity } from '@tabs/metrics/lib/explorer';
import { getMetric } from '@tabs/metrics/lib/store';
import { governMetric, canPromote as canPromoteMetric } from '@tabs/metrics/lib/governance';
import { transition as transitionDataset } from '@tabs/data/lib/store';

import {
  createWorkflow,
  updateWorkflow,
  updateTacit,
  getWorkflow,
  getDomainKnowledge,
  archiveWorkflow,
  deleteWorkflow,
} from '@tabs/knowledge/lib/store';
import { knowledgeConsumers } from '@tabs/knowledge/lib/consumers';
import { fileArtifactPromotion, promoteThroughSeam, isLadderKind, normalizeLadderKind, type LadderKind } from '@core/policy/ladder';
import { pendingHandle } from '@core/mcp/pending';
import {
  serializeWorkflow,
  deriveActors,
  ACTOR_TYPES,
  type Workflow,
  type WorkflowStep,
  type WorkflowRule,
  type ActorType,
  type Actor,
} from '@tabs/knowledge/lib/schema';
import { indexWorkflow, indexDomain, purgeKnowledgeUnits } from '@tabs/knowledge/lib/index-pipeline';

import {
  createFile,
  setDocs as setFileDocs,
  attachObject,
  objectKeyForAsset,
  requestPromotion as requestFilePromotion,
  applyApprovedFilePromotion,
  type FilePromotionRequest,
} from '@tabs/files/lib/store';
import { reindexFile } from '@tabs/files/lib/pipeline-server';
import { putBlob } from '@tabs/files/lib/object-store';
import type { Sensitivity } from '@tabs/files/lib/asset-schema';

import { saveDashboard } from '@tabs/dashboards/lib/store';
import { fromTiles, type ChartSpec } from '@tabs/dashboards/lib/model';
import { claimsFromUser, delegate } from '@core/kernel/identity';

import {
  createSystem,
  writeFile as writeAgentFile,
  getSystemForEdit,
  getSystemForRun,
} from '@tabs/agents/lib/store';
import { isTemplateKey } from '@tabs/agents/lib/templates';
import { buildSystem } from '@tabs/agents/lib/build/server';

import { patchAppDesign, getAppForUser, type AppEpic } from '@tabs/software/lib/apps';
import { normalizeContextGrants } from '@core/kernel/context-grants';

// ============================== PROMOTION (split) =============================
// The GOVERNED separation-of-duties seam, matching the UI: a creator FILES a
// promotion request (enqueued into the shared approvals queue); a Builder/Admin
// in the domain APPLIES it. One tool pair spans datasets + files (extraTabs), so
// both the data and files per-tab lenses expose it.
export const promotionTools: McpTool[] = [
  {
    name: 'request_promotion',
    tab: 'data',
    extraTabs: ['files'],
    minRole: 'creator',
    description:
      'FILE a rung-1 promotion request (My → a governed DOMAIN asset) for ANY ownable artifact: a dataset, file, workflow (`kind: "workflow"`, id `wf_…`), knowledge note (`kind: "personal_knowledge"`, id `pk_…`), connection, dashboard, artifact, app or agent system. Path: the promote step of every tab’s golden path — the ONE governed ladder. Before: create + document the artifact (creating in My scope needs no approval; only this promotion up a scope is gated). After: a domain admin (or tenant admin) in the domain runs `decide_approval` (or `approve_promotion` for dataset/file). Governance: OWNER-ONLY trigger — edit rights are not enough; it does NOT promote, it enqueues the governed request and returns the pending handle. If you are the owner AND already hold the rung-1 authority (a domain admin or platform admin promoting your OWN artifact), you may then decide your own request: the rank and scope gates still apply, and blocking it would simply leave your artifact unpromotable. Certification (Domain → Company) is the separate `request_certification`. Idempotency: filing while a request is pending returns the existing handle.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['dataset', 'file', 'workflow', 'knowledge', 'personal_knowledge', 'connection', 'dashboard', 'artifact', 'app', 'agent_system']
, description: 'What to promote (you must OWN it). A metric is NOT on this list: a metric IS a measure on a dataset, so its audience is its dataset’s — promote the dataset.' },
        id: { type: 'string', description: 'The artifact id you own and have documented.' },
        visibility: { type: 'string', description: 'Requested asset visibility (dataset/file only; default domain).' },
        grants: { type: 'array', description: 'Optional explicit policy grants (dataset/file only; else a domain read grant).' },
      },
      required: ['kind', 'id'],
      examples: [{ kind: 'dataset', id: 'ds_ab12cd', visibility: 'domain' }, { kind: 'workflow', id: 'wf_ab12cd' }, { kind: 'personal_knowledge', id: 'pk_ab12cd' }, { kind: 'connection', id: 'conn_ab12cd' }],
    },
    call: async (user, args) => {
      const id = str(args.id).trim();
      if (!id) fail('request_promotion needs an `id`', 400);
      // `workflow` is the real name of a `wf_…` artifact (ladder kind `knowledge`, kept as persisted);
      // `knowledge` with a `pk_…` id is the note. See `normalizeLadderKind`.
      const kind = normalizeLadderKind(str(args.kind), id);

      // The formerly-DIRECT ladder kinds (knowledge/personal_knowledge/connection/
      // dashboard/artifact/app/agent_system) file through the ONE ladder seam — owner-only,
      // effect applied on approval. An owner who also HOLDS the rung-1 authority can decide
      // this request themself (`canApprove`'s audience-promotion carve-out); the rank and
      // scope gates are unchanged.
      if (isLadderKind(kind)) {
        const approval = await fileArtifactPromotion(kind as LadderKind, id, user);
        return pendingHandle(approval, { artifactKind: kind, target: approval.detail, domain: approval.domain });
      }
      if (kind === 'metric') {
        fail(
          "A metric's audience is its dataset's audience — a metric IS a measure on a governed dataset, so promote the dataset with request_promotion({kind:'dataset'}) in the Data tab and this metric follows.",
          409,
        );
      }
      if (kind !== 'dataset' && kind !== 'file') {
        fail('request_promotion needs `kind` = dataset | file | workflow | personal_knowledge | connection | dashboard | artifact | app | agent_system', 400);
      }
      const p = P(user);
      const opts = {
        visibility: (str(args.visibility) as DataVisibility) || undefined,
        grants: (args.grants as Grant[]) || undefined,
      };
      const approvalKind = kind === 'dataset' ? 'dataset_promote' : 'file_promote';

      // THE OWNER CHECK COMES FIRST, for both kinds. `request*Promotion` is the owner-only
      // trigger and the documentation gate. The duplicate lookup used to run BEFORE it and
      // return the whole pending Approval, so any authenticated principal — including a
      // creator in another domain — could read a foreign asset's name, owner, domain and
      // queued payload (its policy grants included) just by guessing an id while a request
      // was open. The gate runs first now, and the dedup answers with the HANDLE only.
      const req: PromotionRequest | FilePromotionRequest = kind === 'dataset'
        ? requestDatasetPromotion(id, p, opts)
        : requestFilePromotion(id, p, opts);
      const existing = enqueueDedup(approvalKind, id);
      if (existing) {
        return { ...pendingHandle(existing), artifactKind: kind, already: true };
      }

      if (kind === 'dataset') {
        const dsReq = req as PromotionRequest;
        const approval = enqueue({
          kind: 'dataset_promote',
          title: `Promote “${dsReq.datasetName}” to a data asset`,
          detail: `${user.id} requests promoting ${dsReq.datasetName} into ${dsReq.target} (visibility: ${dsReq.visibility}). A domain admin must approve.`,
          agent: user.id,
          domain: dsReq.domain,
          requestedBy: user.id,
          tool: 'data_promote',
          payload: dsReq as unknown as Record<string, unknown>,
          approverRole: 'domain_admin',
          scope: 'domain',
        });
        return pendingHandle(approval, { artifactKind: kind, target: dsReq.target, domain: dsReq.domain });
      }
      const fileReq = req as FilePromotionRequest;
      const approval = enqueue({
        kind: 'file_promote',
        title: `Share “${fileReq.fileName}” with the ${fileReq.domain} domain`,
        detail: `${user.id} requests promoting ${fileReq.fileName} into ${fileReq.target} (visibility: ${fileReq.visibility}). A domain admin must approve.`,
        agent: user.id,
        domain: fileReq.domain,
        requestedBy: user.id,
        tool: 'file_promote',
        payload: fileReq as unknown as Record<string, unknown>,
        approverRole: 'domain_admin',
        scope: 'domain',
      });
      return pendingHandle(approval, { artifactKind: kind, target: fileReq.target, domain: fileReq.domain });
    },
  },
  {
    name: 'approve_promotion',
    tab: 'data',
    extraTabs: ['files'],
    minRole: 'domain_admin',
    description:
      'APPLY a filed promotion request (dataset or file) — the Domain-admin/Admin half of the split. Path: the approve step of the Data/Files golden paths. Before: a creator filed `request_promotion`. Governance: the SAME per-item `canApprove` gate the Governance inbox uses — rank ≥ the item’s approver role AND in its scope, re-checked here and again in-lib; a creator/builder is refused with a typed forbidden. You may clear a rung-1 request you filed on your OWN artifact (otherwise an owner who is also the approver could never promote it), but NOT one raised by a parked agent run — that is decided in Governance so the write executes as the RUNNER. Idempotency: an already-decided request returns a `conflict`.',
    inputSchema: {
      type: 'object',
      properties: { approvalId: { type: 'string', description: 'The approval id from request_promotion.' } },
      required: ['approvalId'],
      examples: [{ approvalId: 'apr_ab12cd34' }],
    },
    call: async (user, args) => {
      const approvalId = str(args.approvalId).trim();
      if (!approvalId) fail('approve_promotion needs an `approvalId`', 400);
      // The NEWEST copy of the request: this process's queue may be older than its real state (in
      // the run worker it was loaded at boot), and a request decided meanwhile in os-ui must answer
      // "already decided" here — never be applied again, or applied after a rejection.
      await refreshApprovalFromMirror(approvalId);
      const approval = getApproval(approvalId);
      if (!approval) fail('Promotion request not found', 404);
      if (approval.status !== 'pending') fail(`Already ${approval.status}`, 409);
      if (approval.kind !== 'dataset_promote' && approval.kind !== 'file_promote') {
        fail('approve_promotion only applies dataset/file promotions', 400);
      }
      // A PARKED AGENT RUN IS NOT DECIDED HERE. An approval carrying a `runId` must be cleared
      // through Governance, because `decide()` fires the resume hook that continues the run and
      // executes the held call AS ITS RUNNER. Applying it here would perform the write as the
      // APPROVER and leave the run parked forever — the escalation silently re-attributed.
      if (approval.runId) {
        fail('This request came from a parked agent run — decide it in Governance (decide_approval), so the write executes as the run’s own runner.', 409);
      }
      // The per-item gate, identical to the Governance inbox: rank ≥ the item's approver role,
      // in scope, and four-eyes except for the rung-1 audience carve-out. The `minRole` floor
      // on this tool is not that gate — it cannot see the item.
      if (!canApprove({ id: user.id, role: user.role, domains: user.domains }, approval)) {
        const need = approval.scope === 'tenant' ? 'a platform Admin' : `a Domain admin of ${approval.domain}`;
        fail(`This request needs ${need}`, 403);
      }
      const p = P(user);
      // Apply BEFORE recording the decision so a blocked gate leaves it pending.
      let applied: unknown;
      if (approval.kind === 'dataset_promote') {
        // T8: the promotion is PHYSICAL — the promote adapter-set runs as the
        // APPROVING Builder (this caller) and the tier flips only on ✓. A failed
        // materialization surfaces the real error and leaves the request pending.
        const out = await publishPromotionLive(approval.payload as unknown as PromotionRequest, p);
        if (!out.ok) {
          // Refused before it ran (the source layer table is missing / unreadable): typed, so the
          // agent rebuilds the layer (or asks for access) instead of reading a raw Trino error.
          const refusal = publishRefusalError(out);
          if (refusal) throw refusal;
          fail(`Physical publish failed (tier unchanged): ${out.error}`, 502);
        }
        applied = out.dataset;
      } else {
        applied = applyApprovedFilePromotion(approval.payload as unknown as FilePromotionRequest, p);
      }
      // Decide on the newest copy too: the apply above can take a while.
      await refreshApprovalFromMirror(approvalId);
      if (!decide(approvalId, 'approve', user.id)) {
        fail(`Applied, but the request was decided elsewhere meanwhile (${getApproval(approvalId)?.status ?? 'gone'}) — check Governance`, 409);
      }
      return { approved: true, kind: approval.kind, approvalId, asset: applied };
    },
  },
];

/** Return the existing pending promotion approval for this asset id, or null. */
function enqueueDedup(kind: 'dataset_promote' | 'file_promote', assetId: string) {
  // Mirror the UI: avoid a duplicate pending request for the same asset.
  return (
    listApprovals({ status: 'pending' }).find((a) => {
      if (a.kind !== kind) return false;
      const pid = kind === 'dataset_promote' ? (a.payload?.datasetId as string) : (a.payload?.fileId as string);
      return pid === assetId;
    }) ?? null
  );
}

