/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * AREA:       runtime
 * FEATURE:    The compact tool set of a chat call, and the governed way to load more inside the turn
 * USER STORY: As the owner I want a chat call to carry about two dozen tool definitions instead of 112, because the
 *             definitions were about 95% of what a turn cost, and I want the rest one governed call away.
 * ARCHITECTURE:
 *   - A call offers: the CORE read/find set (the same names as the external fast surface in `fast-surface.ts`), the
 *     current tab's tools, and the toolsets strong loaded with `enable_tools` earlier in THIS turn. Everything is
 *     intersected with what the user's ROLE may list, so loading can never widen what a role is allowed.
 *   - `enable_tools({ toolsets })` is a harness-local tool (the harness `localTools`), read-only: it only changes
 *     which definitions the next call carries. It is NOT the external `load_toolset` (that one stays on the MCP door).
 *   - Hiding is a convenience, the refusal is the control: a call to a tool that is not loaded is refused with
 *     `tool_not_loaded` BEFORE the confirm gate and the governed door (`closed` in the turn's gate), so nothing is
 *     parked, nothing is dispatched. A loaded tool still goes through the confirm gate, the role floor and OPA.
 *   - A toolset is a tab of the registry (`data`, `knowledge`, ...); a tool added tomorrow lands in its tab's toolset.
 *   - OPERATOR SIZE POLICY (`assistantToolsPolicy`, chart `osUI.assistant.tools` → ASSISTANT_TOOLS_MODE / _ALLOW / _DENY),
 *     for slow local models where every definition costs prompt time: `compact` (default, the set above), `minimal`
 *     (a handful of find/read tools, no tab tools up front, first-sentence descriptions; the rest still one
 *     `enable_tools` away) or `full` (every role tool up front). `allow` / `deny` are name lists applied AFTER the role
 *     filter, to what is offered AND to what may be loaded: they only ever REMOVE tools. `enable_tools` is mandatory
 *     (it is read-only and the only way to reach a toolset; without it a small set is a dead end), so `deny` and
 *     `allow` never remove it.
 *   - WHERE: `mode` shapes the assistant (`agent-loop.ts`, the Home and in-tab chat) only. `allow` / `deny` apply to
 *     every assistant-model path that offers OS tools: that assistant, its save-as turn (`onlyTools`), and the tab
 *     agents (`runTabAgent`: agent chat, app chat). Tab agents keep their tab's fixed set (they have no `enable_tools`
 *     to load more, so a smaller mode would strand them). Agent systems (the engine) offer their own spec'd tools and
 *     are not covered.
 */
import type { ToolSpec } from '@core/runtime/agentic';

export const ENABLE_TOOLS = 'enable_tools';

/** The core read/find set: what everyday questions need. A name that is not registered on a build is simply absent. */
export const CHAT_CORE_TOOLS: readonly string[] = [
  'whoami', 'find', 'list_capabilities', 'get_guide',
  'list_datasets', 'get_dataset', 'query_data',
  'list_metrics', 'get_metric', 'query_metric',
  'list_files', 'search_files', 'get_file',
  'list_knowledge', 'get_knowledge', 'search_knowledge',
  'list_dashboards', 'list_agent_systems', 'get_agent_system',
  'list_software', 'list_connections', 'list_approvals',
];

/** The `minimal` mode's up-front set: identity, finding things, and the governed read of data and knowledge. */
export const CHAT_MINIMAL_TOOLS: readonly string[] = ['whoami', 'find', 'get_guide', 'query_data', 'search_knowledge', 'search_files'];

/** Tools no operator policy removes (see the header). */
export const MANDATORY_CHAT_TOOLS: readonly string[] = [ENABLE_TOOLS];

export type AssistantToolsMode = 'full' | 'compact' | 'minimal';
export type AssistantToolsPolicy = { mode: AssistantToolsMode; allow: ReadonlySet<string> | null; deny: ReadonlySet<string> };
export const DEFAULT_TOOLS_POLICY: AssistantToolsPolicy = { mode: 'compact', allow: null, deny: new Set() };

const warnedPolicy = new Set<string>();
const warnPolicyOnce = (text: string) => { if (!warnedPolicy.has(text)) { warnedPolicy.add(text); console.warn(`[assistant] ${text}`); } };
const nameList = (raw: string | undefined): string[] => (raw ?? '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/**
 * The operator's tool-size policy from the env (chart `osUI.assistant.tools`): ASSISTANT_TOOLS_MODE (full | compact |
 * minimal; anything else = compact, with a warning), ASSISTANT_TOOLS_ALLOW and ASSISTANT_TOOLS_DENY (comma- or
 * space-separated tool names). A mandatory tool in DENY is ignored, with a warning.
 */
export function assistantToolsPolicy(env: Record<string, string | undefined> = process.env): AssistantToolsPolicy {
  const raw = (env.ASSISTANT_TOOLS_MODE ?? '').trim().toLowerCase();
  let mode: AssistantToolsMode = 'compact';
  if (raw === 'full' || raw === 'compact' || raw === 'minimal') mode = raw;
  else if (raw) warnPolicyOnce(`ASSISTANT_TOOLS_MODE=${JSON.stringify(env.ASSISTANT_TOOLS_MODE)} is not full, compact or minimal; using compact.`);
  const allowList = nameList(env.ASSISTANT_TOOLS_ALLOW);
  const denyList = nameList(env.ASSISTANT_TOOLS_DENY);
  const kept = denyList.filter((n) => MANDATORY_CHAT_TOOLS.includes(n));
  if (kept.length) warnPolicyOnce(`ASSISTANT_TOOLS_DENY names ${kept.join(', ')}, which is mandatory (the only way to load a toolset); it stays offered.`);
  return { mode, allow: allowList.length ? new Set(allowList) : null, deny: new Set(denyList.filter((n) => !MANDATORY_CHAT_TOOLS.includes(n))) };
}

/** Does the operator's allow/deny let this tool be offered? Mandatory tools always pass. */
export function policyPermits(policy: AssistantToolsPolicy, name: string): boolean {
  if (MANDATORY_CHAT_TOOLS.includes(name)) return true;
  return !policy.deny.has(name) && (policy.allow === null || policy.allow.has(name));
}

/** The refusal for a tool the operator's allow/deny removed (the model is told plainly; nothing is parked or run). */
export const policyRefusal = (name: string): string => `tool_disabled: ${name} is disabled by the operator (osUI.assistant.tools allow/deny).`;

/**
 * Names in ASSISTANT_TOOLS_ALLOW / _DENY that are not tools of this build: one warning each (once per process), so a
 * typo does not silently allow nothing or deny nothing. Returns the warnings. Called at boot (`instrumentation.ts`)
 * with the registry's names; an external connection's tool (namespaced per user connection) is not in the registry
 * and is reported too, with that caveat in the text.
 */
export function warnUnknownPolicyTools(known: Iterable<string>, policy: AssistantToolsPolicy = assistantToolsPolicy()): string[] {
  const reg = new Set(known);
  const out: string[] = [];
  for (const [key, set] of [['ASSISTANT_TOOLS_ALLOW', policy.allow], ['ASSISTANT_TOOLS_DENY', policy.deny]] as const) {
    for (const n of set ?? []) {
      if (reg.has(n) || MANDATORY_CHAT_TOOLS.includes(n)) continue;
      const text = `${key} names "${n}", which is not a tool of this build (a typo? It has no effect; an external connection's tool is only known per user).`;
      out.push(text);
      warnPolicyOnce(text);
    }
  }
  return out;
}

/** A description cut to its first sentence (max 160 chars): the cheap shortening the `minimal` mode applies. */
export function firstSentence(text: string, max = 160): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const s = m ? m[1] : t;
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

/** What each toolset (a registry tab) is for: shown to strong in the prompt and in refusals. */
export const TOOLSET_INFO: Record<string, string> = {
  data: 'create, ingest, transform, document, quality-check, sync and promote datasets',
  knowledge: 'author, index, publish and retire knowledge; OKF bundles',
  files: 'upload files and reindex the corpus',
  metrics: 'define, preview and promote KPIs',
  dashboards: 'create dashboards',
  agents: 'create, build, run and resume agent systems',
  software: 'design, build, preview, verify, deploy and retire apps',
  connections: 'create, test, configure, promote and retire connections; exposure sets; catalog',
  governance: 'approvals, certification, lineage, history, versions, go-live and retire',
  monitoring: 'monitoring panels, costs and run traces',
  'operating-manual': 'the operating manual and its versions',
  meta: 'conversations and platform helpers',
};

/** The prompt block that tells strong the set is compact and how to load more. `minimal` lists the toolset names only. */
export function toolsetBlock(mode: AssistantToolsMode = assistantToolsPolicy().mode): string {
  if (mode === 'full') return '';
  if (mode === 'minimal') {
    return [
      '--- TOOLS ---',
      'You start with a few read and find tools. Load more with `enable_tools({"toolsets":[...]})`; a tool not loaded is refused.',
      `Toolsets: ${Object.keys(TOOLSET_INFO).join(', ')}.`,
    ].join('\n');
  }
  return [
    '--- TOOLS ---',
    'You start with a compact core set of read and find tools (plus the current tab\'s). To use any other tool, load its toolset',
    'first with `enable_tools({"toolsets":[...]})`; a tool that is not loaded is refused. Loading never widens what your role may do.',
    `Toolsets: ${Object.entries(TOOLSET_INFO).map(([k, v]) => `${k} (${v})`).join('; ')}.`,
  ].join('\n');
}

export const ENABLE_TOOLS_SPEC: ToolSpec = {
  name: ENABLE_TOOLS,
  description: 'Load more tool definitions for the rest of this turn. Read-only: it changes which tools you are offered, not what you are allowed to do.',
  inputSchema: {
    type: 'object',
    properties: { toolsets: { type: 'array', items: { type: 'string', enum: Object.keys(TOOLSET_INFO) }, description: 'Toolsets to load.' } },
    required: ['toolsets'],
  },
};

export type ToolLoader = {
  /** The definitions to send on the next call (role-limited), the local tool included. */
  offered: () => ToolSpec[];
  /** Is this tool offered right now? */
  isLoaded: (name: string) => boolean;
  /** The `enable_tools` handler. */
  enable: (args: Record<string, unknown>) => { text: string; isError: boolean };
};

export function createToolLoader(input: {
  roleTools: ToolSpec[];
  tabOf: (name: string) => string | undefined;
  /** The tab the user is on (its tools are offered up front). */
  tab: string | null;
  /**
   * Tools that belong to no registry tab and are always offered when the role has them: the user's own external
   * connections (Notion) and their import tools. They are few, the user's own, and still go through the confirm gate
   * and OPA, so offering them up front widens nothing.
   */
  alwaysOffered?: ReadonlySet<string>;
  /** The operator's size policy; defaults to the env (`assistantToolsPolicy`). */
  policy?: AssistantToolsPolicy;
}): ToolLoader {
  const policy = input.policy ?? assistantToolsPolicy();
  const loaded = new Set<string>();
  const core = new Set(policy.mode === 'minimal' ? CHAT_MINIMAL_TOOLS : CHAT_CORE_TOOLS);
  const inRole = new Set(input.roleTools.map((t) => t.name));
  // The operator's allow/deny, applied AFTER the role: it can only remove.
  const permitted = (name: string): boolean => policyPermits(policy, name);
  const isLoaded = (name: string): boolean => {
    if (name === ENABLE_TOOLS) return true;
    if (!inRole.has(name) || !permitted(name)) return false;
    if (policy.mode === 'full' || core.has(name) || input.alwaysOffered?.has(name)) return true;
    const tab = input.tabOf(name);
    // `minimal` offers no tab tools up front: the current tab is one `enable_tools` away like any other.
    return tab !== undefined && ((policy.mode !== 'minimal' && tab === input.tab) || loaded.has(tab));
  };
  const shorten = (t: ToolSpec): ToolSpec => (policy.mode === 'minimal' ? { ...t, description: firstSentence(t.description) } : t);
  return {
    isLoaded,
    offered: () => [...input.roleTools.filter((t) => isLoaded(t.name)).map(shorten), ENABLE_TOOLS_SPEC],
    enable: (args) => {
      const asked = Array.isArray(args.toolsets) ? args.toolsets.filter((x): x is string => typeof x === 'string') : [];
      const unknown = asked.filter((t) => !(t in TOOLSET_INFO));
      if (asked.length === 0 || unknown.length > 0) {
        return { isError: true, text: JSON.stringify({ error: { code: 'unknown_toolset', reason: asked.length === 0 ? 'toolsets must name at least one toolset.' : `Unknown toolset: ${unknown.join(', ')}.`, hint: `Choose from: ${Object.keys(TOOLSET_INFO).join(', ')}.` } }) };
      }
      const before = new Set(input.roleTools.filter((t) => isLoaded(t.name)).map((t) => t.name));
      for (const t of asked) loaded.add(t);
      const added = input.roleTools.filter((t) => isLoaded(t.name) && !before.has(t.name)).map((t) => t.name);
      return { isError: false, text: JSON.stringify({ enabled: asked, tools_now_available: added, note: 'These tools are offered from your next call. Writes still ask the user to confirm.' }) };
    },
  };
}
