/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import { isReasoningExhausted, reasoningTokensOf, ReasoningBudgetExhaustedError } from '@core/runtime/reasoning-budget';
import { catalogLimit } from '@core/models/model-limits';
import { stripThinking } from '@tabs/agents/lib/agent-chat-response';
import {
  estimateTokens,
  compactToolResult,
  truncateToTokens,
} from '@core/infra/context/context-assembler';
import type { GatedToolExecutor } from '@core/runtime/confirm-gate';

/**
 * THE AGENTIC ASSISTANT HARNESS (pure core).
 *
 * The shared loop every OS tab assistant runs so it ACTS instead of only
 * chatting: PLAN once with the reasoning tier, then ACT in a bounded tool-calling
 * loop with the light/execution tier — the model calls the tab's MCP tools, we
 * execute them through the SAME governed function the MCP route uses (OPA + role
 * gate + Langfuse, never bypassed), feed the results back, and stop on a final
 * answer or the iteration cap.
 *
 * This module is TRANSPORT-FREE and side-effect-free: the LiteLLM call (`llm`)
 * and the governed tool executor (`callTool`) are INJECTED, so the loop is
 * trivially unit-testable and carries no `fetch`/`server-only` coupling. The
 * server wiring that binds it to LiteLLM + the per-tab MCP registry lives in
 * `lib/assistant/runtime.ts`.
 */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';
export type LlmMessage = {
  role: ChatRole;
  content: string;
  /** OpenAI native tool-call request echoed back on the assistant turn. */
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  /** Links a `role:'tool'` result to the assistant tool_call that requested it. */
  tool_call_id?: string;
};

/** A JSON-schema-ish object (the per-tab MCP `inputSchema`). */
export type ToolSpec = {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
};

export type OpenAiTool = {
  type: 'function';
  function: { name: string; description: string; parameters: ToolSpec['inputSchema'] };
};

export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * Set by the model client when the call's argument text was NOT a JSON object (broken or cut
   * off). `args` is then `{}` and MUST NOT be executed as if the model had sent no arguments.
   */
  argsError?: string;
  /** The argument text as the model sent it, when `argsError` is set (for the error shown back). */
  rawArgs?: string;
};

/** `reasoning_effort` values the OS sends (LiteLLM forwards the parameter unchanged to an OpenAI-compatible provider). */
/** `none` is sent only by the reasoning-budget retry, to a model whose thinking is a toggle (Ollama: `think: false`). */
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

/** Token usage ONE model call reported (chat-completions `usage`, harness shape). */
export type LlmUsage = { input: number; output: number; total: number; /** Of `output`, the tokens spent on reasoning, when the backend reports them (`completion_tokens_details.reasoning_tokens`). */ reasoning?: number };

export type LlmCompletion = {
  content: string;
  toolCalls: ToolCall[];
  /** The backend's `finish_reason` for this reply (`stop`, `tool_calls`, `length`, `content_filter`, …) when it reported one. */
  finishReason?: string;
  /** The model's refusal text, when the backend reported the reply as a refusal. */
  refusal?: string;
  /** The model wrote reasoning (`reasoning_content`): how much text. Never part of `content`. */
  reasoning?: { chars: number };
  /** Set when the reply is the answer to a RETRY after a reasoning-exhausted reply: what the retry changed. */
  retry?: { reason: 'reasoning_exhausted'; maxTokens?: number; reasoningEffort?: ReasoningEffort; firstReasoningTokens: number };
  /** Present only when the backend actually REPORTED usage — never fabricated. */
  usage?: LlmUsage;
  /** The call id the gateway reports for this call (`x-litellm-call-id`), when it went through the gateway. */
  gatewayCallId?: string;
  /**
   * The model wrote a tool call AS TEXT in its reply (no native `tool_calls`): the format seen in the raw text
   * (`text-tool-call.ts`). Detection only — such a call is never run.
   */
  textToolCall?: string;
};

export type LlmRequest = {
  model: string;
  messages: LlmMessage[];
  tools?: OpenAiTool[];
  temperature?: number;
  /**
   * Keep `temperature` as given — ONLY for the listed exceptions (small deterministic calls with a fixed format). Every
   * other call is sampled as its model's vendor recommends (`core/models/model-sampling.ts`).
   */
  fixedSampling?: boolean;
  /** Cap on the model's OWN output (the model window's reserved tail). */
  maxTokens?: number;
  /** `reasoning_effort` for this call (bounded act steps only; see `configuredReasoningEffort`). Absent = not sent. */
  reasoningEffort?: ReasoningEffort;
  /**
   * Where this call sits in the run's Langfuse trace (A3): the run trace id, the `llm.<node>`
   * span it nests under and the agent (`node`). The LiteLLM caller forwards it as gateway metadata so the
   * gateway's own Langfuse callback lands INSIDE the run trace instead of as a stray trace.
   * Absent on calls outside a run (the assistant, classify).
   */
  observe?: { traceId: string; parentObservationId?: string; node?: string; callId?: string };
  /** Ask the gateway to stream; each piece of reply text is handed here as it arrives. */
  onToken?: (text: string) => void;
  /** Aborts the call (the user pressed Stop). */
  signal?: AbortSignal;
  /** What the call is for (`plan`, `act`, `synthesis`, `delegate:<task>`): the per-turn model trace and the Langfuse node. */
  purpose?: string;
  /** The call redoes a worker sub-task on the strong model after the worker's answer failed its check. */
  escalated?: boolean;
  /** The delegation (`delegate_to_worker`, numbered per turn) this call belongs to. */
  delegationId?: number;
};
export type LlmCall = (req: LlmRequest) => Promise<LlmCompletion>;

/** A wrapped `LlmCall` plus accessors for the run's AGGREGATE usage (see {@link trackUsage}). */
export type UsageTracker = {
  llm: LlmCall;
  /** Summed usage over every completion that REPORTED usage; undefined until one does. */
  usage: () => LlmUsage | undefined;
  /** The distinct model names requested through the wrapper (for run pricing). */
  models: () => string[];
};

/**
 * Wrap an `LlmCall` so a run path can read the AGGREGATE token usage across every
 * model call it made (plan + act, every node) — the run-summary trace Monitoring
 * attributes tokens/cost from. Additive and non-breaking: the wrapped call behaves
 * identically. A call that reports no usage contributes 0 while the rest still sum;
 * if NO call reported usage, `usage()` stays undefined (never a fabricated 0).
 */
export function trackUsage(inner: LlmCall): UsageTracker {
  let sum: LlmUsage | undefined;
  const models = new Set<string>();
  const llm: LlmCall = async (req) => {
    models.add(req.model);
    const completion = await inner(req);
    const u = completion.usage;
    if (u) {
      sum = sum
        ? { input: sum.input + u.input, output: sum.output + u.output, total: sum.total + u.total }
        : { input: u.input, output: u.output, total: u.total };
    }
    return completion;
  };
  return { llm, usage: () => sum, models: () => [...models] };
}

/**
 * Execute one governed tool call; returns the model-readable result text. `ctx.idempotencyKey`
 * (set by the team engine, WP-26) identifies the call across replays of its step.
 */
export type ToolExecutor = (name: string, args: Record<string, unknown>, ctx?: { idempotencyKey?: string }) => Promise<{ text: string; isError: boolean }>;

/**
 * A tool call that was NOT executed because it awaits the present user's confirmation. The
 * harness never creates one: a gate (`core/runtime/confirm-gate.ts`) returns it in place of
 * running the call, and the harness carries it out on {@link AgenticResult.pending}.
 */
export type PendingToolCall = {
  /** The confirmation record's id — what a later confirm/decline names. */
  confirmationId: string;
  tool: string;
  args: Record<string, unknown>;
  /** ISO time after which the confirmation can no longer be used. */
  expiresAt: string;
  /**
   * Display-only facts the server looked up for the confirm card (e.g. the subject and sender of the
   * thread a reply goes to). Never executed, never part of `args`, not persisted with the confirmation.
   */
  context?: Record<string, unknown>;
};

/**
 * What a GATED executor answers for one call — the plain executor result, plus the third
 * outcome: `parked` (the call did not run; it awaits the user). `isError` is false on a parked
 * outcome: nothing failed, and nothing happened either.
 */
export type ToolOutcome = { text: string; isError: boolean; parked?: PendingToolCall };

export type AgenticStep = {
  tool: string;
  args: Record<string, unknown>;
  result: string;
  isError: boolean;
  /** The call did NOT run: it awaits the user's confirmation (see {@link PendingToolCall}). */
  parked?: true;
  /** The call did NOT run: an EARLIER call in the same batch parked, so this one was never tried. */
  skipped?: true;
};

export type AgenticResult = {
  plan: string;
  steps: AgenticStep[];
  finalText: string;
  iterations: number;
  /** false once we fell back to the ReAct JSON protocol (model lacks tool-calling). */
  toolCallingSupported: boolean;
  /**
   * The calls this turn parked for the user's confirmation — empty on every turn that parked
   * nothing. When it is non-empty the turn ENDED at the first parked call and `finalText` was
   * composed by the server ({@link parkedFinalText}), never by the model.
   */
  pending: PendingToolCall[];
};

/** Thrown by an `llm` caller when the model/gateway rejects the `tools` param. */
export class ToolCallingUnsupportedError extends Error {
  constructor(message = 'The model does not support tool/function calling') {
    super(message);
    this.name = 'ToolCallingUnsupportedError';
  }
}

export const DEFAULT_MAX_ITERATIONS = 6;

/**
 * Total number of DUPLICATE (already-executed) tool calls a single run tolerates
 * before we stop the ACT loop and force a final synthesis. A model stuck re-firing
 * the identical call every turn (the GATE-4 self-query loop) trips this and hands
 * off with a real answer instead of burning its whole step budget on repeats.
 */
export const DEFAULT_MAX_REPEATED_CALLS = 4;

/**
 * How many CONSECUTIVE tool calls to the SAME tool may ERROR before we stop the ACT
 * loop and force a final synthesis. This catches the "keeps erroring with
 * slightly-varied args" loop (e.g. 34× `query_data` with a bad-SQL variant each turn)
 * that exact-call dedup misses — the args differ, so the signature never collides,
 * but every call is a fresh `isError`. A firm note is injected before the break so the
 * model stops retrying and answers from what it has.
 */
export const DEFAULT_MAX_CONSECUTIVE_TOOL_ERRORS = 4;

/**
 * How many times a single tool may return a TOOL-SHAPE error (a machine-actionable
 * 400 the loop already feeds back — e.g. `commit` with no `files`) before, if a
 * bounded reasoning-tier escalation is wired, we retry the run ONCE on that stronger
 * model. This is the "standard model could not complete the commit" case: the exec
 * tier keeps emitting the same malformed call despite the corrective feedback, so we
 * escalate once — honestly labelled, never silent, never for the happy path, never
 * more than once per run. Below the errorStreak break so a genuinely-stuck loop still
 * stops gracefully if escalation is unavailable or already spent.
 */
const DEFAULT_ESCALATE_AFTER_TOOL_ERRORS = 2;

/**
 * Deterministic signature for a tool call: name + args with keys sorted (so arg
 * order never matters) and string values whitespace-normalized. Only EXACT repeats
 * collide; genuinely-distinct calls keep their own signature and run normally.
 */
export function toolCallSignature(name: string, args: Record<string, unknown>): string {
  return `${name}:${stableStringify(args)}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? JSON.stringify(value.trim().replace(/\s+/g, ' ')) : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const body = Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',');
  return `{${body}}`;
}

export function toOpenAiTools(tools: ToolSpec[]): OpenAiTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

/**
 * Parse a single ReAct-style action out of plain model text (the fallback when a
 * model has no native function-calling). Accepts a fenced ```json block or a bare
 * JSON object; returns the first `{ "tool", "args" }` action found, or null when
 * the text is a final answer (no tool, or an explicit `{ "final": ... }`).
 */
export function parseReactAction(text: string): { tool: string; args: Record<string, unknown> } | null {
  const candidates: string[] = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  // Bare object: from the first "{" to its matching "}" (non-greedy best-effort).
  const brace = text.match(/\{[\s\S]*\}/);
  if (brace) candidates.push(brace[0]);
  for (const raw of candidates) {
    try {
      const obj = JSON.parse(raw.trim()) as Record<string, unknown>;
      if (obj && typeof obj.tool === 'string') {
        return { tool: obj.tool, args: (obj.args as Record<string, unknown>) ?? {} };
      }
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

const REACT_INSTRUCTIONS = [
  '',
  'TOOL PROTOCOL (this model has no native function-calling): to call a tool, reply',
  'with ONLY a single JSON object on its own line: {"tool":"<name>","args":{...}}.',
  'You will then receive an "Observation:" with the result and may call another',
  'tool. When you are done, reply with your final answer as plain prose (no JSON).',
].join('\n');

export function planPrompt(system: string): string {
  return [
    system,
    '',
    'First, think step by step and produce a SHORT numbered plan (3-6 steps) for how',
    'you will fulfil the request using the available tools. Output only the plan.',
  ].join('\n');
}

/**
 * DISCOVER-THEN-ACT directive (#97): agents were GUESSING table FQNs and querying
 * non-existent tables. This tells the model to LEARN the exact resource via the
 * read-only discovery tools before acting. Included only when a relevant action or
 * discovery tool is actually available, so it never clutters an unrelated agent.
 */
function discoveryDirective(tools: ToolSpec[]): string {
  const names = new Set(tools.map((t) => t.name));
  const has = (...t: string[]) => t.some((n) => names.has(n));
  const lines: string[] = [];
  if (has('query_data', 'list_datasets', 'get_dataset', 'profile_dataset')) {
    lines.push(
      '- DATA: before query_data, call list_datasets then get_dataset to obtain the',
      '  EXACT fully-qualified table name (iceberg.<schema>.<table>) — never guess a',
      '  schema or table name. Use profile_dataset to learn the columns before querying.',
      '  Any table name in your role/instructions is a HINT that may be STALE — a dataset',
      "  promoted since then lives at iceberg.<domain>.gold_<slug>, NOT the owner's",
      '  personal_<uid> lane. The FQN get_dataset/profile_dataset return for YOU is the',
      '  only authoritative one; re-resolve it every run and query exactly that, never a',
      '  remembered personal_* path.',
    );
  }
  if (has('search_knowledge', 'list_knowledge')) {
    lines.push('- KNOWLEDGE: use list_knowledge to see what exists, then search_knowledge to retrieve it.');
  }
  if (has('save_knowledge_note')) {
    lines.push('- SAVE AS KNOWLEDGE: to keep a report, result or answer as knowledge, call save_knowledge_note (title + md). A workflow is process documentation (steps + actors), never a place to keep a report.');
  }
  if (has('list_workflows', 'get_workflow', 'author_workflow')) {
    lines.push('- WORKFLOWS: a workflow documents a business process (steps + actors). Use list_workflows / get_workflow to read one; author_workflow only when asked to document a process.');
  }
  if (has('search_files', 'list_files', 'get_file', 'read_app_files')) {
    lines.push('- FILES: use list_files / search_files to find the exact file before reading it.');
  }
  if (lines.length === 0) return '';
  return ['', 'DISCOVER BEFORE YOU ACT — never guess identifiers:', ...lines].join('\n');
}

/**
 * The same directive naming ONLY tools the caller is offered (agent runs: a node is never told to call a tool it does
 * not have). The chat and the software builder keep {@link discoveryDirective} unchanged.
 */
function offeredDiscoveryDirective(tools: ToolSpec[]): string {
  const names = new Set(tools.map((t) => t.name));
  const offered = (...t: string[]) => t.filter((n) => names.has(n));
  const lines: string[] = [];
  const dataFind = offered('list_datasets', 'get_dataset');
  const fqnFrom = offered('get_dataset', 'profile_dataset');
  if (offered('query_data', 'list_datasets', 'get_dataset', 'profile_dataset').length > 0) {
    lines.push(
      `- DATA: ${names.has('query_data') ? 'before query_data, ' : ''}${dataFind.length ? `call ${dataFind.join(' then ')} to obtain` : 'use'} the`,
      '  EXACT fully-qualified table name (iceberg.<schema>.<table>) — never guess a schema or table name.' +
        (names.has('profile_dataset') ? ' Use profile_dataset to learn the columns before querying.' : ''),
      '  Any table name in your role/instructions is a HINT that may be STALE — a dataset',
      "  promoted since then lives at iceberg.<domain>.gold_<slug>, NOT the owner's",
      `  personal_<uid> lane. The FQN ${fqnFrom.length ? `${fqnFrom.join('/')} return` : 'you discover'} for YOU is the`,
      '  only authoritative one; re-resolve it every run and query exactly that, never a',
      '  remembered personal_* path.',
    );
  }
  const know = offered('list_knowledge', 'search_knowledge');
  if (know.length > 0) lines.push(know.length === 2 ? '- KNOWLEDGE: use list_knowledge to see what exists, then search_knowledge to retrieve it.' : `- KNOWLEDGE: use ${know[0]} to find what exists before you rely on it.`);
  if (names.has('save_knowledge_note')) {
    lines.push('- SAVE AS KNOWLEDGE: to keep a report, result or answer as knowledge, call save_knowledge_note (title + md). A workflow is process documentation (steps + actors), never a place to keep a report.');
  }
  const wfRead = offered('list_workflows', 'get_workflow');
  if (wfRead.length > 0 || names.has('author_workflow')) {
    lines.push(`- WORKFLOWS: a workflow documents a business process (steps + actors).${wfRead.length ? ` Use ${wfRead.join(' / ')} to read one;` : ''}${names.has('author_workflow') ? ' author_workflow only when asked to document a process.' : ''}`);
  }
  const fileFind = offered('list_files', 'search_files');
  if (offered('search_files', 'list_files', 'get_file', 'read_app_files').length > 0) {
    lines.push(fileFind.length ? `- FILES: use ${fileFind.join(' / ')} to find the exact file before reading it.` : '- FILES: read only the exact file you were given; never guess a file id.');
  }
  if (lines.length === 0) return '';
  return ['', 'DISCOVER BEFORE YOU ACT — never guess identifiers:', ...lines].join('\n');
}

/** The software builder's closing line (its runs report what they committed, previewed and asked to deploy). */
const BUILD_FINISH = [
  'step. When the goal is met, stop and give a concise final summary of what you',
  'did (files committed, preview URL, deploy-review status).',
];

/**
 * The ACT system prompt. Defaults are the chat's and the software builder's (unchanged). An agent-system run passes
 * `listTools: false` in native tool-calling mode — the tools travel ONCE, as the request's native definitions — and
 * its own neutral `finish` line.
 */
export function actSystem(system: string, plan: string, tools: ToolSpec[], react: boolean, opts: { listTools?: boolean; finish?: string; onlyOfferedNames?: boolean } = {}): string {
  const listTools = react || opts.listTools !== false;
  const toolList = tools.map((t) => `- ${t.name}: ${t.description}`).join('\n');
  return [
    system,
    '',
    'You now EXECUTE this plan by calling the available tools. Do real work — do not',
    'just describe it. Call one tool at a time; use each result to decide the next',
    ...(opts.finish ? [`step. ${opts.finish}`] : BUILD_FINISH),
    opts.onlyOfferedNames ? offeredDiscoveryDirective(tools) : discoveryDirective(tools),
    '',
    'Your plan:',
    plan,
    ...(listTools ? ['', 'Available tools:', toolList] : []),
    react ? REACT_INSTRUCTIONS : '',
  ].join('\n');
}

export const DEFAULT_MESSAGE_BUDGET = 24_000;

/** The one-shot, no-tools synthesis request issued when an ACT loop hits its step cap. */
export const CAP_SYNTHESIS_PROMPT =
  'You have reached your tool-step budget for this turn. Do NOT call any more tools. ' +
  'Using ONLY the information already gathered above, write your best, complete final answer now.';

/** The soft note appended to a cap-synthesised answer so the reader knows checks were skipped. */
export const CAP_NOTE =
  '\n\n_(Note: this answer was synthesized after reaching the tool-step budget — ' +
  'some further checks were skipped. Ask a follow-up to go deeper.)_';

/**
 * Estimate the tokens ONE message costs on the wire. Counts `content` PLUS the
 * `tool_calls` function-name + arguments JSON (an assistant tool call carries no
 * content but a potentially large arguments blob — e.g. a query_data SQL/rows) PLUS
 * a small per-message envelope (role tag, tool_call_id, delimiters). Undercounting
 * these was a contributor to the LiteLLM 400: the budget looked safe but the real
 * request was larger. See lib/models/context-windows.ts for the matching headroom.
 */
const MESSAGE_ENVELOPE_TOKENS = 4;
function messageTokens(m: LlmMessage): number {
  let n = estimateTokens(m.content ?? '') + MESSAGE_ENVELOPE_TOKENS;
  if (m.tool_calls) {
    // Counted as it goes on the wire (id, type, name, arguments as JSON), not name + arguments only:
    // the shorter count under-estimated every tool call by ~10 tokens, enough to push a trimmed
    // request past its budget once the tool definitions grew (#135 + #140 together).
    for (const c of m.tool_calls) n += estimateTokens(JSON.stringify(c)) + MESSAGE_ENVELOPE_TOKENS;
  }
  return n;
}

function messagesTokens(messages: LlmMessage[]): number {
  return messages.reduce((n, m) => n + messageTokens(m), 0);
}

/**
 * Bound an ACT-loop `messages[]` to `budget` tokens — the fix for the LiteLLM 400
 * ContextWindowExceededError. The loop appended full, uncapped tool results, and
 * (in the multi-node graph) inherited the whole transcript, compounding past the
 * model window. This caps every model call at a hard input ceiling.
 *
 * PROTOCOL-SAFE: the leading `system` + `user` turns are PINNED (the task spine),
 * and the conversation tail is bounded WITHOUT breaking the OpenAI tool-call
 * contract — a `role:'tool'` result must stay paired with the `assistant` turn
 * that requested it. So we (1) COMPACT every oversized tool/assistant body in
 * place (row-set → header+first-N; long text → head+tail), then (2) if still over,
 * drop OLDEST turns first while always keeping the pinned head and the most recent
 * turn. As a last resort the pinned head itself is truncated so the ceiling holds.
 */
export function budgetMessages(messages: LlmMessage[], budget: number): LlmMessage[] {
  return budgetMessagesReport(messages, budget).messages;
}

/** What one {@link budgetMessagesReport} call removed: recorded on the run, never silent. */
export type ContextTrim = { dropped: number; beforeTokens: number; afterTokens: number };

/**
 * The note a trimmed request carries, appended to its first (system) message: the MODEL is told
 * that it no longer sees everything, so a missing step result is never read as "it said nothing".
 */
export function contextTrimNote(dropped: number): string {
  const what = dropped > 0
    ? `${dropped} earlier ${dropped === 1 ? 'message was' : 'messages were'} removed to fit the model's context window`
    : "earlier tool results were shortened to fit the model's context window";
  return `\n\n[Context note: ${what}. Their content is no longer visible here; re-read only what you still need, and do not assume it said nothing.]`;
}

/**
 * {@link budgetMessages} with the evidence: the bounded messages AND, when anything was compacted
 * or dropped, a {@link ContextTrim} report (null when the request already fit). Room for the
 * {@link contextTrimNote} is reserved inside the budget, so the note never pushes it over.
 */
export function budgetMessagesReport(messages: LlmMessage[], budget: number): { messages: LlmMessage[]; trim: ContextTrim | null } {
  const beforeTokens = messagesTokens(messages);
  if (beforeTokens <= budget) return { messages, trim: null };
  const reserve = estimateTokens(contextTrimNote(9_999)) + MESSAGE_ENVELOPE_TOKENS;
  const fitted = fitMessages(messages, Math.max(1, budget - reserve));
  const dropped = messages.length - fitted.length;
  const [first, ...rest] = fitted;
  const out = first ? [{ ...first, content: `${first.content}${contextTrimNote(dropped)}` }, ...rest] : fitted;
  return { messages: out, trim: { dropped, beforeTokens, afterTokens: messagesTokens(out) } };
}

/** The bounding itself (see {@link budgetMessages}); only called when the messages do not fit. */
function fitMessages(messages: LlmMessage[], budget: number): LlmMessage[] {

  // Pinned head: the leading system message(s) + the initial user turn(s), before
  // the first assistant/tool turn. These are the task spine and are never dropped.
  let head = 0;
  while (head < messages.length && (messages[head].role === 'system' || messages[head].role === 'user')) {
    head += 1;
  }
  const pinned = messages.slice(0, head);
  const tail = messages.slice(head);

  // (1) Compact oversized tool/assistant bodies in place.
  const compacted = tail.map((m) =>
    (m.role === 'tool' || m.role === 'assistant') && m.content
      ? { ...m, content: compactToolResult(m.content) }
      : m,
  );

  // (2) Drop oldest tail turns until it fits, but keep at least the last message.
  const pinnedTokens = messagesTokens(pinned);
  let start = 0;
  while (
    start < compacted.length - 1 &&
    pinnedTokens + messagesTokens(compacted.slice(start)) > budget
  ) {
    // Advance past a whole turn: an assistant(tool_calls) + its trailing tool msgs.
    start += 1;
    while (start < compacted.length - 1 && compacted[start].role === 'tool') start += 1;
  }
  const keptTail = compacted.slice(start);

  // (2b) If the pinned head fits but head + kept tail still overflows (a single
  // large last turn that compaction couldn't shrink enough), truncate the last
  // kept message to close the remaining gap — the ceiling is non-negotiable.
  if (pinnedTokens <= budget && keptTail.length > 0) {
    const overflow = pinnedTokens + messagesTokens(keptTail) - budget;
    if (overflow > 0) {
      const lastIdx = keptTail.length - 1;
      const last = keptTail[lastIdx];
      const allowed = Math.max(0, estimateTokens(last.content) - overflow);
      keptTail[lastIdx] = { ...last, content: truncateToTokens(last.content, allowed) };
    }
  }

  // (3) Last resort: pinned head alone still over budget → truncate it to fit.
  if (pinnedTokens > budget) {
    const shrunk: LlmMessage[] = [];
    let used = 0;
    for (const m of pinned) {
      const remaining = budget - used;
      if (remaining <= 0) break;
      const text = estimateTokens(m.content) > remaining ? truncateToTokens(m.content, remaining) : m.content;
      shrunk.push({ ...m, content: text });
      used += estimateTokens(text);
    }
    return shrunk;
  }

  return [...pinned, ...keptTail];
}

/**
 * Run the PLAN → ACT loop. Returns the plan, every governed tool call made, and
 * the final answer. Guarantees: planning uses `planModel` with NO tools; acting
 * uses `actModel`; tool calls are executed only via the injected governed
 * `callTool`; the loop is bounded by `maxIterations`; and if the model rejects
 * the `tools` param we transparently fall back to a ReAct JSON protocol.
 */
export async function runAgentic(opts: {
  system: string;
  userMessages: { role: 'user' | 'assistant'; content: string }[];
  tools: ToolSpec[];
  /**
   * The governed executor — and it must come out of a gate constructor
   * (`core/runtime/confirm-gate.ts`), so a caller cannot compile without CHOOSING whether its
   * tool calls are confirmed by the user, held by the engine, read-only, or explicitly ungated.
   * The brand is a compile-time property; the harness does not re-check it at runtime.
   */
  callTool: GatedToolExecutor;
  llm: LlmCall;
  planModel: string;
  actModel: string;
  maxIterations?: number;
  /**
   * Input token budget for EVERY model call — the hard ceiling the assembled
   * messages are bounded to (fixes the LiteLLM 400 ContextWindowExceededError).
   * The server wiring passes the model window minus reserved output; unset uses a
   * safe default.
   */
  budget?: number;
  /** Cap on the model's own output per call (the reserved-output tail). */
  maxOutputTokens?: number;
  /** Optional progress hook — called after each governed tool step executes. */
  onStep?: (step: AgenticStep) => void;
  /** Optional hook — called once with the plan text as soon as PLAN completes. */
  onPlan?: (plan: string) => void;
  /**
   * BOUNDED reasoning escalation (opt-in). When a single tool returns a TOOL-SHAPE
   * error {@link DEFAULT_ESCALATE_AFTER_TOOL_ERRORS} times in this run and this model
   * is set, the ACT loop switches to it for the rest of the run — ONCE, never for the
   * happy path. Unset (the default) = no escalation, exactly the prior behaviour.
   */
  escalateActModel?: string;
  /**
   * Called once, the moment escalation fires, with the tool that kept failing and the
   * model being escalated to. The build route plumbs this to a labelled activity line
   * ("standard model could not complete the commit — retrying once on the reasoning
   * model") so the switch is always visible, never silent.
   */
  onEscalate?: (info: { tool: string; from: string; to: string; failures: number; reason?: string }) => void;
  /**
   * A harness-local tool the LEAD (the worker, in cost-saving mode) may call to hand the task to `escalateActModel`
   * (`escalate_to_strong`). Handled here, never sent to the governed executor. Once only.
   */
  escalateToolName?: string;
  /**
   * Harness-local tools: handled here, never sent to the governed executor (`delegate_to_worker`, `enable_tools`).
   * A name is only here when the tool was OFFERED this turn, so a call to it when it was not offered falls through
   * to the executor and is refused there like any unknown tool.
   */
  localTools?: Record<string, (args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>>;
  /**
   * The tool definitions to send on THIS act call, asked before every call. Lets a turn start with a compact set and
   * grow it (`enable_tools`). Absent = `tools`, fixed for the run.
   */
  toolsProvider?: () => ToolSpec[];
  /**
   * WRITE tools (e.g. `commit`) whose FAILED calls must never re-run byte-identically. The
   * dedup ledger only short-circuits a prior SUCCESS, so a `commit` that failed the compile
   * gate would otherwise re-run the exact same rejected code up to the error-streak cap (the
   * observed build loop). When a call to one of these tools has the byte-identical signature
   * of a prior FAILED call, it is short-circuited WITHOUT re-running and fed a STRONGER
   * corrective note (the prior diagnostics + "you MUST change the code"), stopping the loop at
   * n=1. Unset ⇒ no such guard (the exact prior behaviour for every non-build assistant).
   */
  writeToolNames?: string[];
  /**
   * C1 — ONE Langfuse trace per TURN. When set, every model call this loop makes (plan,
   * each act iteration, the cap synthesis) forwards it as `LlmRequest.observe`, so the
   * gateway's own Langfuse callback logs INTO that trace instead of creating a fresh,
   * unlinked trace per call. Unset ⇒ exactly the prior behaviour (N orphan traces), which
   * is what every caller got before the assistant path started passing one.
   */
  observe?: { traceId: string; parentObservationId?: string; node?: string; callId?: string };
  /**
   * Stream the ACT model's reply text as it is written (native tool calling only: the ReAct
   * fallback's text is protocol JSON and is never streamed). The final text is still the return value.
   */
  onToken?: (text: string) => void;
  /** Aborts the model calls of this run (the user pressed Stop). */
  signal?: AbortSignal;
}): Promise<AgenticResult> {
  const maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const budget = opts.budget ?? DEFAULT_MESSAGE_BUDGET;
  const user = opts.userMessages.map((m) => ({ role: m.role, content: m.content }));

  // (a) PLAN — reasoning tier, no tools. Budget the plan prompt too.
  const planCompletion = await opts.llm({
    model: opts.planModel,
    messages: budgetMessages([{ role: 'system', content: planPrompt(opts.system) }, ...user], budget),
    temperature: 0.2,
    maxTokens: opts.maxOutputTokens,
    purpose: 'plan',
    ...(opts.observe ? { observe: opts.observe } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const plan = stripThinking(planCompletion.content) || '(no plan produced)';
  opts.onPlan?.(plan);

  // (b) ACT — execution tier, bounded tool-calling loop.
  const steps: AgenticStep[] = [];
  const wire = toOpenAiTools(opts.tools);
  let react = false; // flips to true if the model rejects native tool-calling
  let messages: LlmMessage[] = [
    { role: 'system', content: actSystem(opts.system, plan, opts.tools, react) },
    ...user,
  ];

  // Dedup ledger: how many times each EXACT (tool,args) signature has been
  // requested this run. The first request executes through the governed executor;
  // every later request for the same signature is answered with a SHORT synthetic
  // note (the real result is already above in the transcript) so context stays
  // bounded instead of re-appending the full payload — the 60k-token loop fix.
  // Value tracks the outcome: only a prior SUCCESS is dedup-able. A prior ERROR is
  // left re-runnable so a retry of a transient failure (e.g. a stale-cache 404) is
  // never answered from the failed result — the errorStreak guard stops real loops.
  const executedSignatures = new Map<string, { count: number; ok: boolean }>();
  let repeatedCalls = 0;
  // Same-signature WRITE guard (the build loop fix): a `commit` (or any writeTool) that
  // FAILED the compile gate must not re-run byte-identically. Map an errored write
  // signature → its exact error text so an identical re-submit is short-circuited with a
  // STRONGER corrective note (the same diagnostics + "you MUST change the code") instead of
  // re-running the doomed commit. Only WRITE tools qualify (a failed READ may be transient).
  const writeTools = new Set(opts.writeToolNames ?? []);
  const failedWriteSignatures = new Map<string, string>();
  // Consecutive same-tool ERROR tracker (the varied-args error loop). Reset the
  // instant a different tool runs or any call succeeds; trips the break once a tool
  // errors DEFAULT_MAX_CONSECUTIVE_TOOL_ERRORS times in a row.
  let errorStreakTool = '';
  let errorStreak = 0;

  // Bounded reasoning escalation state. `actModel` starts on the injected exec tier and
  // is swapped ONCE to `escalateActModel` when a tool has failed on a shape error enough
  // times. `toolErrorCounts` counts TOTAL (not just consecutive) errors per tool this run
  // so the trigger survives an interleaved success — the point is "this write kept failing
  // despite the corrective feedback", not "failed N in a row".
  let actModel = opts.actModel;
  let escalated = false;
  const toolErrorCounts = new Map<string, number>();

  // PARKED calls: a gate answered "not run — awaits the user". The turn ends at the first one.
  const pending: PendingToolCall[] = [];

  let iterations = 0;
  let finalText = '';
  let forcedStop = false;
  // OUTER retry: normally runs the ACT loop once. If it exhausts its step budget (cap or
  // forcedStop) WITHOUT a final answer and a bounded reasoning escalation is wired+unused,
  // we escalate the model, reset the per-attempt counters, and give the stronger model ONE
  // fresh pass over the SAME transcript — the "standard model ran out of steps, retry once
  // on reasoning" path from the coordinator's budget-exhaustion evidence. At most one such
  // retry per run (guarded by `escalated`).
  // eslint-disable-next-line no-constant-condition
  while (true) {
  while (iterations < maxIterations) {
    let completion: LlmCompletion;
    try {
      completion = await opts.llm({
        model: actModel,
        messages: budgetMessages(messages, budget),
        tools: react ? undefined : opts.toolsProvider ? toOpenAiTools(opts.toolsProvider()) : wire,
        temperature: 0.2,
        maxTokens: opts.maxOutputTokens,
        purpose: 'act',
        ...(opts.observe ? { observe: opts.observe } : {}),
        ...(opts.onToken && !react ? { onToken: opts.onToken } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    } catch (e) {
      // Native tool-calling unsupported → rebuild the system prompt with the ReAct
      // protocol and retry this same iteration WITHOUT the tools param. Any other
      // error propagates to the caller (the route surfaces it cleanly).
      if (!react && e instanceof ToolCallingUnsupportedError) {
        react = true;
        messages = [
          { role: 'system', content: actSystem(opts.system, plan, opts.tools, react) },
          ...user,
        ];
        continue;
      }
      throw e;
    }

    // Resolve the requested tool calls: native structured calls, else a ReAct
    // action parsed from the text. No calls → this completion is the final answer.
    const calls: ToolCall[] =
      !react && completion.toolCalls.length > 0
        ? completion.toolCalls
        : reactCall(completion.content);

    // The lead's own answer is unusable (a refusal, or nothing at all): with an escalation model wired and
    // unused, redo THIS step on it instead of ending the turn on nothing. Once; the trace says why.
    const refused = !!completion.refusal || completion.finishReason === 'content_filter';
    const empty = calls.length === 0 && !stripThinking(completion.content);
    if ((refused || empty) && opts.escalateActModel && !escalated && opts.escalateActModel !== actModel) {
      escalated = true;
      const from = actModel;
      actModel = opts.escalateActModel;
      opts.onEscalate?.({ tool: 'run', from, to: actModel, failures: 0, reason: refused ? 'refusal' : 'empty answer' });
      continue;
    }

    if (calls.length === 0) {
      // No answer because a reasoning model spent its whole output budget thinking: say exactly that, not "(empty)".
      if (isReasoningExhausted(completion)) throw new ReasoningBudgetExhaustedError(reasoningTokensOf(completion), actModel, catalogLimit(actModel)?.target ?? actModel, opts.maxOutputTokens);
      finalText = stripThinking(completion.content);
      break;
    }

    iterations += 1;

    // Record the assistant turn so the model sees its own request in context.
    if (react) {
      messages.push({ role: 'assistant', content: completion.content });
    } else {
      messages.push({
        role: 'assistant',
        content: completion.content,
        tool_calls: calls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
      });
    }

    // Execute each call through the governed executor and feed the result back —
    // UNLESS it's an exact repeat, in which case answer with a short synthetic note
    // (dedup) so we never re-run the tool or re-append its full result.
    for (let callIndex = 0; callIndex < calls.length; callIndex += 1) {
      const call = calls[callIndex];
      // The lead hands the task up: handled here (never the governed door), once.
      if (opts.escalateToolName && call.name === opts.escalateToolName) {
        const reason = typeof call.args.reason === 'string' && call.args.reason.trim() ? call.args.reason.trim().slice(0, 300) : 'the worker judged the task too hard';
        let text: string;
        if (opts.escalateActModel && !escalated && opts.escalateActModel !== actModel) {
          escalated = true;
          const from = actModel;
          actModel = opts.escalateActModel;
          opts.onEscalate?.({ tool: call.name, from, to: actModel, failures: 0, reason });
          text = 'Escalated: the strong model takes over this task from here. Continue with the task.';
        } else {
          text = 'You are already on the strong model; continue with the task yourself.';
        }
        const step: AgenticStep = { tool: call.name, args: call.args, result: text, isError: false };
        steps.push(step);
        opts.onStep?.(step);
        if (react) messages.push({ role: 'user', content: `Observation: ${text}` });
        else messages.push({ role: 'tool', tool_call_id: call.id, content: text });
        continue;
      }
      // A harness-local tool (offered this turn): run here, recorded as a step, fed back like any result.
      const localTool = opts.localTools?.[call.name];
      if (localTool) {
        const out = call.argsError
          ? { text: JSON.stringify({ error: { code: 'invalid_argument', reason: `${call.name} was NOT run: its arguments were not valid JSON (${call.argsError}).` } }), isError: true }
          : await localTool(call.args);
        const step: AgenticStep = { tool: call.name, args: call.args, result: out.text, isError: out.isError };
        steps.push(step);
        opts.onStep?.(step);
        if (react) messages.push({ role: 'user', content: `Observation: ${out.text}` });
        else messages.push({ role: 'tool', tool_call_id: call.id, content: out.text });
        continue;
      }
      // A call whose argument text was not a JSON object is NEVER executed with `{}` in its
      // place: the model is told, and may send it again.
      if (call.argsError) {
        const note = JSON.stringify({ error: { code: 'invalid_argument', reason: `${call.name} was NOT run: its arguments were not valid JSON (${call.argsError}). Send the call again with a complete JSON object.` } });
        const step: AgenticStep = { tool: call.name, args: call.args, result: note, isError: true };
        steps.push(step);
        opts.onStep?.(step);
        if (react) messages.push({ role: 'user', content: `Observation: ${note}` });
        else messages.push({ role: 'tool', tool_call_id: call.id, content: note });
        continue;
      }
      const sig = toolCallSignature(call.name, call.args);
      const prior = executedSignatures.get(sig);

      if (prior && prior.ok) {
        // Already ran this exact call SUCCESSFULLY this run → do NOT call it again;
        // the real result is above. A prior ERROR falls through and re-executes.
        repeatedCalls += 1;
        executedSignatures.set(sig, { count: prior.count + 1, ok: true });
        const note = dedupNote(prior.count);
        const step: AgenticStep = { tool: call.name, args: call.args, result: note, isError: false };
        steps.push(step);
        opts.onStep?.(step);
        if (react) {
          messages.push({ role: 'user', content: `Observation: ${note}` });
        } else {
          messages.push({ role: 'tool', tool_call_id: call.id, content: note });
        }
        continue;
      }

      // SAME-SIGNATURE WRITE GUARD: a WRITE tool re-submitting byte-identical args that
      // already FAILED does NOT re-run — the exact same code would fail the exact same way
      // (the build loop). Short-circuit with a STRONGER corrective note carrying the prior
      // diagnostics, so the model MUST change the code before committing again.
      const priorWriteError = writeTools.has(call.name) ? failedWriteSignatures.get(sig) : undefined;
      if (priorWriteError !== undefined) {
        const note = identicalWriteNote(call.name, priorWriteError);
        const step: AgenticStep = { tool: call.name, args: call.args, result: note, isError: true };
        steps.push(step);
        opts.onStep?.(step);
        if (react) {
          messages.push({ role: 'user', content: `Observation: ${note}` });
        } else {
          messages.push({ role: 'tool', tool_call_id: call.id, content: note });
        }
        // Count it toward the streak so a model that keeps re-submitting still hands off.
        if (call.name === errorStreakTool) errorStreak += 1;
        else {
          errorStreakTool = call.name;
          errorStreak = 1;
        }
        if (errorStreak >= DEFAULT_MAX_CONSECUTIVE_TOOL_ERRORS) {
          forcedStop = true;
          break;
        }
        continue;
      }

      const out = await opts.callTool(call.name, call.args);

      // THE THIRD OUTCOME — PARKED. The gate did not run the call; it awaits the user. So:
      //   - it is NOT recorded in `executedSignatures` (an identical later call must not be told
      //     "you already ran this") nor in `failedWriteSignatures` (it did not fail);
      //   - it does NOT touch the error streak or the escalation counters;
      //   - the batch STOPS here: every later call in it is answered "not executed" without
      //     reaching the executor, because it was chosen on the assumption this one would run;
      //   - the turn ENDS, and its final text is composed by the server below — the model gets
      //     no further completion in which it could claim the action happened.
      if (out.parked) {
        pending.push(out.parked);
        const step: AgenticStep = { tool: call.name, args: call.args, result: out.text, isError: false, parked: true };
        steps.push(step);
        opts.onStep?.(step);
        if (react) messages.push({ role: 'user', content: `Observation: ${out.text}` });
        else messages.push({ role: 'tool', tool_call_id: call.id, content: out.text });
        for (const later of calls.slice(callIndex + 1)) {
          const skipped: AgenticStep = { tool: later.name, args: later.args, result: SKIPPED_AFTER_PARK_NOTE, isError: false, skipped: true };
          steps.push(skipped);
          opts.onStep?.(skipped);
          if (react) messages.push({ role: 'user', content: `Observation: ${SKIPPED_AFTER_PARK_NOTE}` });
          else messages.push({ role: 'tool', tool_call_id: later.id, content: SKIPPED_AFTER_PARK_NOTE });
        }
        break;
      }

      // Record the OUTCOME after the call: a success becomes dedup-able; an error is
      // recorded ok:false so an identical retry re-runs instead of being short-circuited.
      executedSignatures.set(sig, { count: (prior?.count ?? 0) + 1, ok: !out.isError });
      // Remember a FAILED write's exact signature+error so an identical re-commit is caught
      // above next turn (and clear it on a success, so a later real change can re-use args).
      if (writeTools.has(call.name)) {
        if (out.isError) failedWriteSignatures.set(sig, out.text);
        else failedWriteSignatures.delete(sig);
      }
      const step: AgenticStep = { tool: call.name, args: call.args, result: out.text, isError: out.isError };
      steps.push(step);
      opts.onStep?.(step);

      // BOUNDED reasoning escalation: if a tool keeps returning a shape error despite the
      // corrective feedback we already fed back, retry the run ONCE on the stronger model.
      // Fires at most once per run, only when an escalation model is wired, and is always
      // surfaced via `onEscalate` so the tier switch is labelled — never silent.
      if (out.isError) {
        const failures = (toolErrorCounts.get(call.name) ?? 0) + 1;
        toolErrorCounts.set(call.name, failures);
        if (
          !escalated &&
          opts.escalateActModel &&
          opts.escalateActModel !== actModel &&
          failures >= DEFAULT_ESCALATE_AFTER_TOOL_ERRORS
        ) {
          escalated = true;
          const from = actModel;
          actModel = opts.escalateActModel;
          opts.onEscalate?.({ tool: call.name, from, to: actModel, failures });
        }
      }

      // Track a CONSECUTIVE same-tool error streak (varied-args error loop). A success,
      // or a switch to a different tool, resets it. On the Nth in a row, inject a firm
      // note as the tool result so the model sees a stop instruction, then break to the
      // graceful final-synthesis path below.
      if (out.isError && call.name === errorStreakTool) {
        errorStreak += 1;
      } else {
        errorStreakTool = out.isError ? call.name : '';
        errorStreak = out.isError ? 1 : 0;
      }
      const streakBroken = errorStreak >= DEFAULT_MAX_CONSECUTIVE_TOOL_ERRORS;
      const feedback = streakBroken ? errorStreakNote(errorStreak, call.name) : out.text;
      if (react) {
        messages.push({ role: 'user', content: `Observation: ${feedback}` });
      } else {
        messages.push({ role: 'tool', tool_call_id: call.id, content: feedback });
      }
      if (streakBroken) {
        forcedStop = true;
        break;
      }
    }

    // A parked call ends the turn. `finalText` is set HERE, by the server, which is also what
    // keeps the two paths below from running: the budget-exhaustion escalation and the cap
    // synthesis both require an empty `finalText`, and both would hand the model another
    // completion.
    if (pending.length > 0) {
      finalText = parkedFinalText(pending, steps.filter((s) => s.skipped).length);
      break;
    }

    // A node stuck re-firing identical calls has exhausted its repeat budget: stop
    // the ACT loop and fall through to the final-synthesis path so it still emits a
    // real answer from the data already gathered and HANDS OFF.
    if (repeatedCalls >= DEFAULT_MAX_REPEATED_CALLS || forcedStop) {
      forcedStop = true;
      break;
    }
  }

  // BUDGET-EXHAUSTION escalation: the standard tier ran out of steps (or was force-stopped)
  // without finishing. If a reasoning tier is wired and we have NOT yet escalated, retry the
  // whole ACT loop ONCE on it — a fresh step budget over the same transcript, with a nudge to
  // finish the buildable work (commit) rather than narrate. Bounded: `escalated` guards it to
  // one retry. Otherwise fall through to the honest cap synthesis.
  if (!finalText && opts.escalateActModel && !escalated && opts.escalateActModel !== actModel) {
    escalated = true;
    const from = actModel;
    actModel = opts.escalateActModel;
    opts.onEscalate?.({ tool: 'run', from, to: actModel, failures: iterations });
    messages.push({
      role: 'user',
      content:
        'The previous model reached its tool-step budget WITHOUT completing the build. Do NOT ' +
        'write a plan or instructions essay. Finish the buildable work now: author the code and ' +
        'call `commit` with the files this turn. If you genuinely cannot commit, say so in one line.',
    });
    iterations = 0;
    forcedStop = false;
    repeatedCalls = 0;
    errorStreak = 0;
    errorStreakTool = '';
    continue; // re-enter the inner ACT loop on the escalated model
  }
  break; // outer retry done
  }

  if (!finalText && (iterations >= maxIterations || forcedStop)) {
    // Cap hit mid-work: don't leave the node with a bare notice. Ask the model for
    // ONE final no-tools synthesis of everything it already gathered (the transcript
    // holds every tool observation), then append a SOFT cap note. The node returns a
    // real, useful answer — a downstream teammate/user gets a conclusion, not a stub.
    try {
      const synth = await opts.llm({
        model: actModel,
        messages: budgetMessages(
          [
            ...messages,
            {
              role: 'user',
              content: CAP_SYNTHESIS_PROMPT,
            },
          ],
          budget,
        ),
        temperature: 0.2,
        maxTokens: opts.maxOutputTokens,
        purpose: 'synthesis',
        ...(opts.observe ? { observe: opts.observe } : {}),
      });
      finalText = stripThinking(synth.content);
    } catch {
      // Synthesis call failed — fall through to the plain note below.
    }
    finalText = finalText ? `${finalText}${CAP_NOTE}` : `Reached the tool step limit (cap) before finishing — review the steps above and continue if needed.${CAP_NOTE}`;
  }

  if (!finalText) finalText = '(no final answer produced)';

  return { plan, steps, finalText, iterations, toolCallingSupported: !react, pending };
}

/** The result every call AFTER a parked one in the same batch gets — it never reaches the executor. */
export const SKIPPED_AFTER_PARK_NOTE =
  'not executed: an earlier action awaits the user. Nothing was run for this call.';

/**
 * The final text of a turn that parked — composed by the SERVER, never synthesised by the model.
 * A model asked to summarise a turn whose write did not run will, some of the time, say it ran;
 * so it is not asked. Names only the tools: the arguments belong on the confirmation itself.
 */
export function parkedFinalText(pending: PendingToolCall[], skippedCount = 0): string {
  const names = pending.map((p) => `\`${p.tool}\``).join(', ');
  const one = pending.length === 1;
  const lines = [
    `Nothing has been changed yet. ${one ? 'One action is' : `${pending.length} actions are`} waiting for your confirmation: ${names}.`,
    `${one ? 'It has' : 'They have'} NOT been run. Confirm or decline to continue.`,
  ];
  if (skippedCount > 0) {
    lines.push(
      `${skippedCount === 1 ? 'One further step was' : `${skippedCount} further steps were`} not attempted, because ${skippedCount === 1 ? 'it' : 'they'} came after the action that is waiting.`,
    );
  }
  return lines.join(' ');
}

/**
 * The SHORT synthetic result returned in place of re-running an already-executed
 * call. `priorCount` is how many times it ran before this repeat (1 on the first
 * repeat). It stays tiny (no re-appended payload) so context stays bounded, and it
 * escalates in firmness the more the model loops.
 */
export function dedupNote(priorCount: number): string {
  if (priorCount >= 2) {
    return (
      'You are repeating a tool call in a loop. STOP calling tools now and give your ' +
      'best final answer using the data already gathered above.'
    );
  }
  return (
    'You already ran this exact call earlier in this conversation — its result is ' +
    'above. Do NOT run it again; use that result to compute your answer, then ' +
    'continue. If you have what you need, produce your final answer now.'
  );
}

/**
 * The firm note injected in place of the tool result when a tool has ERRORED N times
 * in a row (the varied-args error loop). It tells the model to stop retrying and
 * answer from what it has — the loop then breaks to the graceful final-synthesis path.
 */
export function errorStreakNote(streak: number, tool: string): string {
  return (
    `Your last ${streak} ${tool} calls all errored. Stop retrying — the same approach ` +
    `keeps failing. Fix your approach or answer from what you already have. Do NOT call ` +
    `${tool} again; give your best final answer now using the information gathered above.`
  );
}

/**
 * The STRONGER corrective note injected in place of re-running a WRITE tool (e.g. `commit`)
 * that was re-submitted byte-identically after already failing. It does NOT re-run the
 * doomed call; it replays the exact prior diagnostics and demands a code change first — the
 * n=1 stop for the build loop where an unchanged commit kept re-failing the compile gate.
 */
function identicalWriteNote(tool: string, priorError: string): string {
  return (
    `You re-submitted byte-identical ${tool} args that ALREADY FAILED — the exact same ` +
    `code would fail the exact same way, so it was NOT run again. You MUST change the code ` +
    `at the file:line named below before committing again; do not resubmit it unchanged.\n` +
    `The diagnostics from that identical attempt, again:\n${priorError}`
  );
}

/** ReAct-mode call resolution: one action per turn, or none (final answer). */
export function reactCall(content: string): ToolCall[] {
  const action = parseReactAction(content);
  return action ? [{ id: `react-${action.tool}`, name: action.tool, args: action.args }] : [];
}
