/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * AREA:       core / runtime
 * FEATURE:    A reasoning model that spent its whole output budget thinking is not an "empty reply".
 * USER STORY: As a user of a reasoning model (thinking always on) I get my answer, or the exact
 *             reason there is none, instead of "the model returned nothing".
 * ARCHITECTURE:
 *   - A reasoning model writes its thinking as `reasoning_content` and counts it against `max_tokens`
 *     (OpenAI chat-completions; LiteLLM passes `reasoning_content` through,
 *     https://docs.litellm.ai/docs/reasoning_content). With a tight `max_tokens` the reply is
 *     `finish_reason: "length"`, `content: ""`, all tokens in the reasoning.
 *   - `withReasoningRetry` wraps an `LlmCall`: on exactly that shape it asks ONCE more with `reasoning_effort: low`
 *     (a runaway model needs to think less; a bigger cap alone does not cure it) and, only when the cap was
 *     tight (below the normal output reserve), a larger `max_tokens` (four times, never above the reserve or the
 *     model's max output); if the retry is exhausted too, or nothing is left to change, it throws
 *     {@link ReasoningBudgetExhaustedError} naming the reasoning tokens, the role and the model.
 *   - A model whose thinking is only a TOGGLE (`reasoningControl: 'toggle'` in the catalog: Ollama, or
 *     `model_info.supports_reasoning_effort: false`) ignores `low` (LiteLLM 1.109.1 maps low/medium/high to
 *     Ollama `think: true`, so `low` changes nothing). Its retry sends `reasoning_effort: none` (Ollama
 *     `think: false`) and raises `max_tokens` to the model's max output (`max_output_tokens`) when known.
 *     Models that honour levels keep the behaviour above, unchanged.
 *   - It is applied in the ONE model caller (`liteLlmCaller`) and in the assistant caller
 *     (`complete.ts`), so the chat loop, `runtime.ts`, `escalate.ts` and the agent graph all get it.
 *   - Not touched: a length stop WITH content (kept, marked cut off by the engine), a tool call cut off
 *     (the engine's own retry), and an empty reply from a model that did not reason (the engine's nudge).
 */
import type { LlmCall, LlmCompletion, LlmRequest, ReasoningEffort } from '@core/runtime/agentic';
import { modelContext, outputCeiling, safetyHeadroom } from '@core/models/context-windows';
import { catalogLimit } from '@core/models/model-limits';

/** The retry asks for this many times the budget that was exhausted. */
export const REASONING_RETRY_FACTOR = 4;

/** `finish_reason: length`, nothing said, nothing called, and reasoning present. */
export function isReasoningExhausted(c: Pick<LlmCompletion, 'content' | 'toolCalls' | 'finishReason' | 'reasoning'>): boolean {
  return c.finishReason === 'length' && !c.content.trim() && c.toolCalls.length === 0 && c.reasoning !== undefined;
}

export class ReasoningBudgetExhaustedError extends Error {
  readonly code = 'reasoning_budget_exhausted';
  readonly reasoningTokens: number;
  readonly role: string;
  readonly model: string;
  readonly maxTokens?: number;
  constructor(reasoningTokens: number, role: string, model: string, maxTokens?: number) {
    super(`the model spent its whole output budget on reasoning (${reasoningTokens} tokens); raise the output limit for ${role}/${model}${exhaustedHint(role, model)}`);
    this.name = 'ReasoningBudgetExhaustedError';
    this.reasoningTokens = reasoningTokens;
    this.role = role;
    this.model = model;
    this.maxTokens = maxTokens;
  }
}

/** The reasoning tokens the reply reports; else what the output usage says; else a ~4 chars/token estimate of the text. */
export function reasoningTokensOf(c: LlmCompletion): number {
  return c.usage?.reasoning ?? c.usage?.output ?? Math.ceil((c.reasoning?.chars ?? 0) / 4);
}

/**
 * What to change for the ONE retry, given the model and the first call; `null` = nothing left to change.
 * Shared by `withReasoningRetry` and the assistant caller (`complete.ts`).
 */
/** A ~4 chars/token estimate of what a request sends as input (messages and tool definitions). */
export function estimateRequestTokens(req: Pick<LlmRequest, 'messages' | 'tools'>): number {
  return Math.ceil((JSON.stringify(req.messages ?? []).length + JSON.stringify(req.tools ?? []).length) / 4);
}

/**
 * The biggest `max_tokens` a toggle-model retry may ask for: the model's max output, but never so much that
 * input + output passes the window (`contextWindow − input − safetyHeadroom`): the input was budgeted against the
 * normal reserve only. Never below the previous cap (`floor`).
 */
export function retryOutputCap(model: string, inputTokens: number, floor = 0): number {
  const ctx = modelContext(model);
  const room = ctx.contextWindow - inputTokens - safetyHeadroom(ctx.contextWindow);
  return Math.max(floor, Math.min(outputCeiling(model), room));
}

export function reasoningRetryPlan(model: string, used: number | undefined, firstEffort: ReasoningEffort | undefined, inputTokens = 0): { maxTokens: number; effort?: ReasoningEffort } | null {
  const ctx = modelContext(model);
  const ceiling = outputCeiling(model);
  if (catalogLimit(model)?.reasoningControl === 'toggle') {
    // Levels are ignored: switch thinking OFF and give the answer the model's output room that still fits the window.
    const effort: ReasoningEffort | undefined = firstEffort === 'none' ? undefined : 'none';
    const next = Math.max(1, retryOutputCap(model, inputTokens, used ?? 0));
    if (effort === undefined && next <= (used ?? 0)) return null;
    return { maxTokens: next, ...(effort ? { effort } : {}) };
  }
  // A RUNAWAY (the model used its normal budget and was still thinking) is cured by thinking LESS, not by
  // a bigger cap: one retry at `low` effort, same cap. A TIGHT cap (below the normal output reserve) is
  // first raised toward that reserve (four times, never past it), together with the lower effort.
  const effort: ReasoningEffort | undefined = firstEffort === 'low' ? undefined : 'low';
  const tight = used === undefined || used < ctx.reservedOutput;
  const next = used === undefined ? ceiling : tight ? Math.min(ceiling, ctx.reservedOutput, used * REASONING_RETRY_FACTOR) : used;
  // Nothing left to change (already `low`, already at the biggest cap).
  if (effort === undefined && next <= (used ?? 0)) return null;
  return { maxTokens: next, ...(effort ? { effort } : {}) };
}

/** The settings that fix it, named in the error (operators read it in the log, Langfuse and the run view). */
function exhaustedHint(role: string, model: string): string {
  const toggle = catalogLimit(role)?.reasoningControl === 'toggle';
  return toggle
    ? ` (retried with thinking off, reasoning_effort=none): set max_output_tokens in the model_info of ${model} in LiteLLM (Platform > Models), or osUI.modelContextWindows.${role}.maxOutput, or map ${role} to a variant with thinking disabled`
    : ` (retried at reasoning_effort=low): set max_output_tokens in the model_info of ${model} in LiteLLM (Platform > Models) or osUI.modelContextWindows.${role}.maxOutput; if the model ignores reasoning_effort levels, set model_info.supports_reasoning_effort: false so the retry turns thinking off`;
}

export function withReasoningRetry(call: LlmCall): LlmCall {
  return async (req: LlmRequest) => {
    const first = await call(req);
    if (!isReasoningExhausted(first)) return first;
    const target = catalogLimit(req.model)?.target ?? req.model;
    const spent = reasoningTokensOf(first);
    const used = req.maxTokens && req.maxTokens > 0 ? req.maxTokens : undefined;
    const plan = reasoningRetryPlan(req.model, used, req.reasoningEffort, estimateRequestTokens(req));
    // Nothing left to change: the precise failure at once.
    if (!plan) throw new ReasoningBudgetExhaustedError(spent, req.model, target, used);
    const { maxTokens: next, effort } = plan;
    const second = await call({ ...req, maxTokens: next, ...(effort ? { reasoningEffort: effort } : {}) });
    if (isReasoningExhausted(second)) throw new ReasoningBudgetExhaustedError(reasoningTokensOf(second), req.model, target, next);
    return { ...second, retry: { reason: 'reasoning_exhausted', maxTokens: next, ...(effort ? { reasoningEffort: effort } : {}), firstReasoningTokens: spent } };
  };
}

/**
 * `reasoning_effort` per KIND of step, so bounded work does not reason as long as the plan or the report:
 * ACT steps (bounded tool work) low, the PLAN and the FINAL report medium (or high). Env, rendered by the
 * chart from `osUI.reasoningEffort` ({act, plan, final}):
 *   MODEL_REASONING_EFFORT_ACT, MODEL_REASONING_EFFORT_PLAN, MODEL_REASONING_EFFORT_FINAL.
 * Each is OFF unless set: LiteLLM 1.109 forwards the parameter unchanged to an OpenAI-compatible provider
 * (proved in `reasoning-budget.e2e.test.ts`), but whether the MODEL honours it is the provider's decision,
 * and a provider that rejects it would reject every call. Values: low, medium, high; anything else is
 * ignored with a warning.
 */
export type ReasoningEfforts = { act?: ReasoningEffort; plan?: ReasoningEffort; final?: ReasoningEffort };
const warnedEfforts = new Set<string>();
function parseEffort(name: string, raw: string | undefined): ReasoningEffort | undefined {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return undefined;
  if (v === 'low' || v === 'medium' || v === 'high') return v;
  if (!warnedEfforts.has(`${name}=${v}`)) {
    warnedEfforts.add(`${name}=${v}`);
    console.warn(`[models] ${name}=${JSON.stringify(raw)} is not "low", "medium" or "high"; reasoning_effort is not sent for that step kind.`);
  }
  return undefined;
}
export function configuredReasoningEfforts(env: Record<string, string | undefined> = process.env): ReasoningEfforts {
  const act = parseEffort('MODEL_REASONING_EFFORT_ACT', env.MODEL_REASONING_EFFORT_ACT);
  const plan = parseEffort('MODEL_REASONING_EFFORT_PLAN', env.MODEL_REASONING_EFFORT_PLAN);
  const final = parseEffort('MODEL_REASONING_EFFORT_FINAL', env.MODEL_REASONING_EFFORT_FINAL);
  return { ...(act ? { act } : {}), ...(plan ? { plan } : {}), ...(final ? { final } : {}) };
}

/**
 * The efforts for the WORKER role in an agent run: `MODEL_REASONING_EFFORT_WORKER_ACT` / `_PLAN` / `_FINAL` (chart
 * `osUI.reasoningEffortWorker`), each falling back to the role-free value above. The worker is a reasoning model
 * that honours `reasoning_effort`; the strong role keeps the role-free values.
 */
export function configuredWorkerReasoningEfforts(env: Record<string, string | undefined> = process.env): ReasoningEfforts {
  const base = configuredReasoningEfforts(env);
  const act = parseEffort('MODEL_REASONING_EFFORT_WORKER_ACT', env.MODEL_REASONING_EFFORT_WORKER_ACT) ?? base.act;
  const plan = parseEffort('MODEL_REASONING_EFFORT_WORKER_PLAN', env.MODEL_REASONING_EFFORT_WORKER_PLAN) ?? base.plan;
  const final = parseEffort('MODEL_REASONING_EFFORT_WORKER_FINAL', env.MODEL_REASONING_EFFORT_WORKER_FINAL) ?? base.final;
  return { ...(act ? { act } : {}), ...(plan ? { plan } : {}), ...(final ? { final } : {}) };
}

