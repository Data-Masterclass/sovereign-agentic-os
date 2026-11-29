/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import { NextResponse } from 'next/server';
import { requireUser } from '@core/kernel/auth';
import { apiError, errorResponse } from '@core/kernel/route-server';
import { errorBody, isServerCode } from '@core/kernel/server-message';
import { beginApply, decide, decisionSettled, endApply, ensureHydrated, getApproval, listApprovals, recordEffect } from '@core/policy/approvals';
import { canApprove, canSee, canWithdraw, roleLabel } from '@core/policy/roles';
import { withdrawHeldCall } from '@core/policy/withdraw';
import { applyEffect, publishRefusalReply } from '@core/policy/effects';
import { buildEffectDeps } from '@core/policy/ladder';
import { record as audit } from '@core/policy/audit';
import { remember } from '@core/policy/standing';
import { guardAppIntent } from '@core/kernel/app-intent';
import { ensureHydrated as ensureSettingsHydrated } from '@tabs/admin/lib/settings';

export const dynamic = 'force-dynamic';

/**
 * The unified Governance inbox API (governance-golden-path.md §1).
 *   GET  -> the queue, SCOPED: Admin = tenant, Builder = own domain, User = own.
 *   POST { id, decision, remember? } -> decide. On approve the platform EXECUTES
 *     the governed effect (deploy/grant/egress/promote/run), records audit, and —
 *     if "approve & remember" — writes a standing policy. An approval IS an action.
 *     A Company certification may carry `personalData: { confirmed, reason }` — the certifier's
 *     confirmation under the personal-data rule (admin setting); a refusal answers with `code` +
 *     `personalData` (the columns and the fix) and leaves the request pending.
 *   POST { id, decision: 'withdraw' } -> the requester of a parked agent run takes its held
 *     call back (`withdrawHeldCall`): not executed, the run continues, status `withdrawn`.
 */
export async function GET() {
  await ensureHydrated();
  // requireUser() (not currentUser()) so the first-run credential gate applies.
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return errorResponse(e);
  }
  const visible = listApprovals().filter((a) => canSee(user, a));
  return NextResponse.json({
    approvals: visible.map((a) => ({ ...a, mayApprove: canApprove(user, a), mayWithdraw: a.status === 'pending' && canWithdraw(user, a) })),
    pending: visible.filter((a) => a.status === 'pending').length,
    role: roleLabel(user.role),
  });
}

export async function POST(req: Request) {
  // requireUser() (not currentUser()) so the first-run credential gate applies.
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return errorResponse(e);
  }

  // REVIEW H-1: deciding an approval is a HUMAN act. An app's injected intent carries
  // `agent-run` only, so a call that announces itself as an app — or presents an app intent — is
  // refused here with the reason, and the app frame's CSP keeps app JavaScript off this route in
  // the first place. An app asks the OS host shell to render the confirmation instead; the shell
  // is what posts, and it is the user who decides. A cross-site POST is refused outright.
  const intent = guardAppIntent(req.headers, user, 'approval-decide');
  if (!intent.ok) return NextResponse.json({ error: intent.reason }, { status: intent.status });

  let body: { id?: string; decision?: 'approve' | 'reject' | 'withdraw'; remember?: boolean; personalData?: unknown };
  try {
    body = await req.json();
  } catch {
    return apiError(400, 'Invalid JSON body', 'request.invalidJson');
  }
  const id = String(body?.id ?? '');
  // WITHDRAW is the requester's own act, not a decision — it has its own rule (`canWithdraw`),
  // never passes through `canApprove`, and can only ever stop the call.
  if (body?.decision === 'withdraw') {
    const out = await withdrawHeldCall({ id: user.id, role: user.role, domains: user.domains }, id);
    if (!out.ok) return NextResponse.json({ error: out.reason, code: out.code }, { status: out.status });
    return NextResponse.json({ approval: { ...out.approval }, applied: null, withdrawn: true, resume: out.approval.resume });
  }
  const decision = body?.decision === 'reject' ? 'reject' : 'approve';
  const existing = getApproval(id);
  if (!existing) return apiError(404, 'Approval not found', 'approvals.notFound');
  if (!canSee(user, existing)) return apiError(403, 'Out of scope', 'approvals.outOfScope');
  if (existing.status !== 'pending') {
    return apiError(409, `Already ${existing.status}`, 'approvals.alreadyDecided', { status: existing.status });
  }
  if (!canApprove(user, existing)) {
    if (existing.scope === 'tenant') return apiError(403, 'This item needs an Administrator', 'approvals.needsAdmin');
    const role = roleLabel(existing.approverRole);
    return apiError(403, `This item needs a ${role} of ${existing.domain}`, 'approvals.needsRoleOfDomain', { role, domain: existing.domain });
  }

  // APPLY BEFORE DECIDING on approve — the order the MCP door already used. Deciding first
  // marked a request `approved` and only then discovered the effect could not run (a legacy
  // metric request, a gate refusal, an unreachable publisher), leaving a permanently-approved
  // item with nothing applied and no way to retry it. The queue's own rule is that a refusal
  // leaves the request PENDING, and the two front doors must not disagree about it.
  if (decision === 'approve') {
    const target = existing;
    // CLAIM FIRST: the effect runs before `decide()`, so another door (an inline approval of the same
    // held write) must not run it meanwhile. Whichever door claims second is refused.
    if (!beginApply(target.id)) return apiError(409, 'This item is already being applied or was decided', 'approvals.alreadyApplying');
    try {
    let effect;
    try {
      // The saved personal-data rule (certify reads it; until read it fails closed to `block`).
      await ensureSettingsHydrated();
      effect = await applyEffect(target, { id: user.id, role: user.role, domains: user.domains }, buildEffectDeps(), { personalData: body?.personalData });
    } catch (e) {
      audit({
        actor: user.id,
        action: 'approve',
        subject: target.tool || target.kind,
        domain: target.domain,
        reason: `Effect FAILED — request left pending: ${(e as Error).message}`,
        detail: { approvalId: target.id, error: (e as Error).message },
      });
      recordEffect(target.id, { applied: `Effect failed: ${(e as Error).message}`, live: false });
      // The CAUSE travels in `error`, and the STATUS is the gate's own (403/409/…) rather than
      // a blanket 502 — a refusal and an outage are different facts.
      return NextResponse.json(
        {
          approval: { ...getApproval(target.id) },
          applied: null,
          // A typed refusal (e.g. the personal-data rule) keeps its flat code and detail for the inbox;
          // otherwise the reply carries the UI code for "Effect failed: …" (a dotted code the effect's own
          // error carried describes the inner sentence, not this one, so it is never copied here).
          ...(typeof (e as { code?: unknown }).code === 'string' && !isServerCode((e as { code: string }).code)
            ? { error: `Effect failed: ${(e as Error).message}`, code: (e as { code: string }).code }
            : errorBody(`Effect failed: ${(e as Error).message}`, 'approvals.effectFailed', { detail: (e as Error).message })),
          ...((e as { personalData?: unknown }).personalData ? { personalData: (e as { personalData: unknown }).personalData } : {}),
        },
        { status: (e as { status?: number }).status ?? 502 },
      );
    }
    if (!effect.ok) {
      // An effect that RAN and reported failure is as audit-worthy as one that threw: a physical
      // publish that could not materialise is the very event an auditor asks about later, and
      // `recordEffect` alone writes it only onto the card.
      audit({
        actor: user.id,
        action: 'approve',
        subject: target.tool || target.kind,
        domain: target.domain,
        reason: `Effect did not complete — request left pending: ${effect.applied}`,
        detail: { approvalId: target.id, kind: target.kind, publish: effect.publish },
      });
      recordEffect(target.id, { applied: effect.applied, live: false, publish: effect.publish });
      // Refused before anything ran (the source layer table is missing / unreadable): the coded
      // envelope with 409 / 403, so the inbox shows the translated "rebuild the layer" message.
      const refusal = publishRefusalReply(effect.publish);
      if (refusal) {
        return NextResponse.json(
          { approval: { ...getApproval(target.id) }, applied: null, ...refusal.body, publish: effect.publish },
          { status: refusal.status },
        );
      }
      return NextResponse.json(
        { approval: { ...getApproval(target.id) }, applied: null, error: effect.applied, publish: effect.publish },
        { status: 502 },
      );
    }
    const decidedOk = decide(id, 'approve', user.id);
    if (!decidedOk) return apiError(409, 'Could not decide (raced?)', 'approvals.raced');
    let standingPolicyId: string | undefined;
    if (body?.remember && decidedOk.rememberable) {
      standingPolicyId = remember({
        kind: decidedOk.kind,
        payload: decidedOk.payload,
        domain: decidedOk.domain,
        createdBy: user.id,
        fromApproval: decidedOk.id,
      }).id;
    }
    recordEffect(decidedOk.id, { applied: effect.applied, live: effect.live, standingPolicyId, publish: effect.publish });
    audit({
      actor: user.id,
      action: effect.audit.action,
      subject: effect.audit.subject,
      domain: decidedOk.domain,
      reason: effect.audit.reason + (standingPolicyId ? ' (+ standing policy)' : ''),
      detail: { approvalId: decidedOk.id, ...effect.audit.detail, standingPolicyId },
    });
    // A2: for an agent-run approval the decide() hook resumed the run as its runner — wait for
    // it so the card can show what the resume did (done / refused / failed) right away.
    await decisionSettled(decidedOk.id);
    return NextResponse.json({
      approval: { ...getApproval(decidedOk.id) },
      applied: effect.applied,
      live: effect.live,
      publish: effect.publish,
      standingPolicyId,
      resume: getApproval(decidedOk.id)?.resume,
    });
    } finally {
      endApply(target.id);
    }
  }

  // Only REJECT remains — approve returned above. A reject needs no effect: it writes back to
  // the Software release record where that applies, audits, and resumes a parked run so the
  // agent receives the typed rejection.
  const updated = decide(id, 'reject', user.id);
  if (!updated) return apiError(500, 'Could not decide', 'approvals.couldNotDecide');
  {
    // A Software deploy-review reject must ALSO write back to the release record —
    // flip the app's deploy state review → preview so the Software app shows the
    // deploy was rejected (back to the free preview loop), not stuck "awaiting
    // review". Same seam the Software UI's deny uses; best-effort (audited on fail).
    if (updated.kind === 'app_deploy') {
      const cardId = String((updated.payload as { cardId?: string })?.cardId ?? '');
      const decideDeploy = buildEffectDeps().decideDeploy;
      if (cardId && decideDeploy) {
        try {
          await decideDeploy(cardId, { id: user.id, role: user.role, domains: user.domains }, 'deny');
        } catch (e) {
          audit({
            actor: user.id,
            action: 'deny',
            subject: updated.tool || updated.kind,
            domain: updated.domain,
            reason: `Deploy reject write-back failed: ${(e as Error).message}`,
            detail: { approvalId: updated.id, cardId, error: (e as Error).message },
          });
        }
      }
    }
    audit({
      actor: user.id,
      action: 'deny',
      subject: updated.tool || updated.kind,
      domain: updated.domain,
      reason: `${updated.kind} denied`,
      detail: { approvalId: updated.id },
    });
    // A2: a denied agent-run approval still RESUMES the parked run (the agent gets the typed rejection).
    await decisionSettled(updated.id);
    return NextResponse.json({ approval: { ...getApproval(updated.id) }, applied: null, resume: getApproval(updated.id)?.resume });
  }
}
