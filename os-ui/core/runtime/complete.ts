/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import { wireSampling } from '@core/models/model-sampling';
import { ensureModelLimitsFresh } from '@core/models/model-limits-live';
import 'server-only';
import { config } from '@core/kernel/config';
import { gatewayFetch } from '@core/adapters/litellm/gateway-fetch';
import {
  callerCredential, runCredentialConfigured, NoRunCredentialError,
  BudgetExceededError, isBudgetRejection,
} from '@core/infra/litellm-credential';
import { getAssistantModel, ensureHydrated as ensureModelCatalogHydrated } from '@tabs/admin/lib/models';
import { ensureModelRolesFresh } from '@core/models/roles';
import { noteDeprecatedAlias } from '@core/models/role-mapping';
import { checkCap } from '@core/policy/cost';
import { outputCeiling } from '@core/models/context-windows';
import { catalogLimit } from '@core/models/model-limits';
import { ReasoningBudgetExhaustedError, retryOutputCap } from '@core/runtime/reasoning-budget';
import type { ReasoningEffort } from '@core/runtime/agentic';

/**
 * THE ONE ASSISTANT LLM.
 *
 * A single server helper that every built-in artifact-building assistant calls —
 * Agents build chat, Software build chat, the Big Bets planner, the Knowledge
 * assistant and the Metric agent. It resolves the model an admin chose in
 * Platform Admin → Models & Providers (typically the STACKIT managed LLM) and
 * runs the completion through the GOVERNED LiteLLM gateway (the SCOPED agent key —
 * never the master key — Langfuse-audited), tagging the caller identity AND
 * domain so every assistant turn is attributable (A3).
 *
 * When no assistant model is configured it throws {@link AssistantNotConfiguredError}
 * — an HONEST, admin-actionable error. There is NO silent fake-AI fallback.
 *
 * The transport (`caller`) is injectable so the loop is unit-testable offline
 * without a gateway.
 */

export class AssistantNotConfiguredError extends Error {
  status = 503;
  constructor(
    message = 'The assistant LLM is not configured. A platform admin must register a model (e.g. the STACKIT managed LLM) in Platform Admin → Models & Providers and set it as the assistant.',
  ) {
    super(message);
    this.name = 'AssistantNotConfiguredError';
  }
}

/**
 * Thrown when a governance cost cap (Governance → Cost & limits) would be breached
 * by this completion — the model is NOT called. 402 Payment Required is the honest
 * status: the request is well-formed but the spend ceiling is reached.
 */
export class CostCapExceededError extends Error {
  status = 402;
  constructor(reason: string) {
    super(`Cost cap reached: ${reason}. Raise the cap in Governance → Cost & limits or wait for the period to reset.`);
    this.name = 'CostCapExceededError';
  }
}

/**
 * Make the admin's model choices current before a call resolves one: the role pins (settings) and
 * the assistant pin (models catalog) are both hydrated on demand, so a fresh pod or the run worker
 * would otherwise answer on the deployment default and ignore what the admin saved. Both stores
 * are fail-soft themselves (an unreadable mirror keeps what is held).
 */
export async function ensureAssistantModelFresh(): Promise<void> {
  await ensureModelRolesFresh();
  await ensureModelCatalogHydrated();
}

/** Resolve the id of the ONE assistant model, or throw the honest error. */
export function resolveAssistantModelId(): string {
  const m = getAssistantModel();
  if (!m) throw new AssistantNotConfiguredError();
  return m.id;
}

export type AssistantMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type AssistantRequest = {
  model: string;
  messages: AssistantMessage[];
  temperature?: number;
  /** Keep `temperature` as given (a listed exception: a small deterministic call with a fixed format). */
  fixedSampling?: boolean;
  /** Caller identity, threaded to the gateway for audit attribution. */
  user?: string;
  /** The caller's domain, when known — drives per-domain spend attribution. */
  domain?: string;
  /** The surface the call is for, as the `tab:` spend tag. Default `assistant`. */
  tab?: string;
  signal?: AbortSignal;
};

/** A transport that turns one request into the model's text. Injected in tests. */
export type AssistantCaller = (req: AssistantRequest) => Promise<string>;

// 240s default — the reasoning tier (all Software stages since 0.6.107, plus Design/Science)
// can take well over the old 90s for a heavy generation; a shorter cap aborted mid-response
// and surfaced as "the model did not respond in time" with nothing produced.
const LLM_TIMEOUT_MS = Number(process.env.LLM_CHAT_TIMEOUT_MS ?? '') || 240_000;

/** The live caller: POST the governed LiteLLM gateway /v1/chat/completions. */
export function liteLlmAssistantCaller(): AssistantCaller {
  return async (req) => {
    // Checked per CALL, not when the caller is built: a factory that throws at
    // module scope takes down every module that constructs one eagerly.
    if (!runCredentialConfigured()) throw new NoRunCredentialError();
    noteDeprecatedAlias(req.model, 'an assistant model call');
    // The catalog behind the roles must be current before the model's sampling is resolved (cached; one read a minute).
    await ensureModelLimitsFresh();
    // The scoped agent key, never the master key — the assistant is a run path
    // too, so the same model allowlist and spend cap must bind to it.
    const cred = callerCredential({
      userId: req.user ?? 'system',
      domain: req.domain ?? 'platform',
      tab: req.tab ?? 'assistant',
    });
    // One POST. `maxTokens` is only set on the retry below; the first call leaves the cap to the gateway, as before.
    const post = async (maxTokens?: number, effort?: ReasoningEffort): Promise<{ content: string; length: boolean; reasoned: boolean; tokens: number }> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
      // Chain an external abort signal (caller timeout) into ours.
      if (req.signal) req.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
      let res: Response;
      let text: string;
      try {
        res = await gatewayFetch(`${config.litellmUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${cred.apiKey}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            model: req.model,
            messages: req.messages,
            // The model's vendor-recommended sampling (`core/models/model-sampling.ts`); 0.2 when none is published.
            ...wireSampling(req),
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
          ...(effort ? { reasoning_effort: effort } : {}),
            // Caller identity + Langfuse audit tags (the gateway is the governance point).
            user: cred.user,
            metadata: { tags: ['assistant', ...cred.tags] },
          }),
          cache: 'no-store',
          signal: ctrl.signal,
        });
        text = await res.text();
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        // A budget rejection is a typed, actionable state — not a raw 400.
        if (isBudgetRejection(res.status, text)) throw new BudgetExceededError(text.slice(0, 300));
        throw new Error(`LiteLLM ${res.status}: ${text.slice(0, 300)}`);
      }
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error(`LiteLLM returned non-JSON: ${text.slice(0, 200)}`);
      }
      const choices = (data.choices ?? []) as Array<Record<string, unknown>>;
      const message = (choices[0]?.message ?? {}) as Record<string, unknown>;
      const usage = data.usage as { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } } | undefined;
      const thinking = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
      const content = String(message.content ?? '').trim();
      return { content, length: choices[0]?.finish_reason === 'length', reasoned: thinking.trim().length > 0, tokens: usage?.completion_tokens_details?.reasoning_tokens ?? usage?.completion_tokens ?? Math.ceil(thinking.length / 4) };
    };
    const first = await post();
    if (first.content || !(first.length && first.reasoned)) return first.content;
    // A reasoning model that spent its whole budget thinking: ask once more, larger, within the model's max output.
    // `low` for a model that honours levels; thinking OFF (`none`) for a toggle-only model (Ollama), which ignores `low`.
    const target = catalogLimit(req.model)?.target ?? req.model;
    const toggle = catalogLimit(req.model)?.reasoningControl === 'toggle';
    // A toggle model's bigger cap must still fit the window next to the input (`retryOutputCap`).
    const next = toggle ? Math.max(1, retryOutputCap(req.model, Math.ceil(JSON.stringify(req.messages).length / 4))) : outputCeiling(req.model);
    const second = await post(next, toggle ? 'none' : 'low');
    if (second.content) return second.content;
    if (second.length && second.reasoned) throw new ReasoningBudgetExhaustedError(second.tokens, req.model, target, next);
    return second.content;
  };
}

/**
 * Run a single completion on the ONE assistant model through the governed gateway.
 * Throws {@link AssistantNotConfiguredError} when no assistant model is configured.
 */
// Tiny probe amount for the pre-call cap check. Self-hosted models cost $0/token,
// so a cap primarily BLOCKS once live LiteLLM spend has been reconciled toward the
// ceiling (Governance cost.reconcileSpendFromLiteLLM). A cap already AT its limit
// blocks the next call; a cap with headroom lets it through.
const CAP_PROBE = 0.01;

/**
 * Enforce governance cost caps for this caller BEFORE the model runs. Checks the
 * most-specific applicable cap (caller's domain, then tenant). Over cap → throws
 * {@link CostCapExceededError} and the transport is never called. No cap → allowed.
 * This is the live enforcement seam for the Governance → Cost & limits caps.
 */
function enforceCostCaps(domains: string[] | undefined): void {
  for (const subject of domains ?? []) {
    const check = checkCap({ scope: 'domain', subject, amount: CAP_PROBE });
    if (!check.allowed) throw new CostCapExceededError(check.reason);
  }
  const tenant = checkCap({ scope: 'tenant', subject: 'tenant', amount: CAP_PROBE });
  if (!tenant.allowed) throw new CostCapExceededError(tenant.reason);
}

export async function assistantComplete(
  messages: AssistantMessage[],
  opts: {
    user?: { id: string; domains?: string[] } | string;
    temperature?: number;
    /** Keep `temperature` as given — only for the listed exceptions (`core/models/model-sampling.ts`). */
    fixedSampling?: boolean;
    caller?: AssistantCaller;
    signal?: AbortSignal;
    /**
     * OPTIONAL explicit model (a LiteLLM model_name, e.g. `roleModel('reasoning')`).
     * Default: the ONE admin-configured assistant model. Callers that split work
     * across the reasoning/standard tiers (DQ remediation proposals) pass this;
     * everything else keeps the single-assistant behaviour. Cost caps + audit
     * tagging apply identically either way.
     */
    model?: string;
    /** The surface this call is for (the `tab:` spend tag). Default `assistant`. */
    tab?: string;
  } = {},
): Promise<{ content: string; model: string }> {
  if (!(opts.model && opts.model.trim().length > 0)) await ensureAssistantModelFresh();
  const model = opts.model && opts.model.trim().length > 0 ? opts.model : resolveAssistantModelId();
  const caller = opts.caller ?? liteLlmAssistantCaller();
  const user = typeof opts.user === 'string' ? opts.user : opts.user?.id;
  const domains = typeof opts.user === 'string' ? undefined : opts.user?.domains;
  // A3 review: the ACTIVE operating domain is what the user is working in; `domains[0]` is only
  // the fallback when no domain is active (or the caller passed a bare id).
  const activeDomain = typeof opts.user === 'string' ? undefined : (opts.user as { activeDomain?: string | null } | undefined)?.activeDomain ?? undefined;
  // Live cost-cap enforcement: an over-cap caller is blocked before spend.
  enforceCostCaps(domains);
  // A3: the caller's ACTIVE (else first) domain rides to the gateway as `domain:` — per-domain spend.
  const content = await caller({ model, messages, temperature: opts.temperature, ...(opts.fixedSampling ? { fixedSampling: true } : {}), user, domain: activeDomain ?? domains?.[0], tab: opts.tab, signal: opts.signal });
  return { content, model };
}
