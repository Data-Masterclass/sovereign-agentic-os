/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 */
import 'server-only';
import { trinoSqlError, TABLE_MISSING_CODE, TABLE_MISSING_HINT, TABLE_DENIED_CODE, TABLE_DENIED_HINT } from '@core/mcp/trino-sql-error';
import type { CurrentUser } from '@core/kernel/auth';
import type { ChatArtifact } from '@core/runtime/chat-artifacts';
import { ROLES, canPromote, type Role } from '@core/kernel/session';
import { config } from '@core/kernel/config';
import { ENGINE_UNAVAILABLE, isOfflineMockRefused } from '@core/kernel/offline-mock';
import { codedAppsEnabled, ensureHydrated as ensureSettingsHydrated } from '@tabs/admin/lib/settings';
import { listSystems, ensureHydrated as agentsHydrated } from '@tabs/agents/lib/store';
import { getRegisteredTools, getBundleTools, hydrateAllBundles } from '@core/mcp/registry';
import { withLifecycleArg, lifecycleView } from '@core/mcp/list-args';
import { runWithSurface, currentSurface } from '@core/infra/request-surface';
import '@core/mcp/register-base';
import '@core/mcp/register-experimental';
import {
  RESOURCES,
  RESOURCE_TEMPLATES,
  resourcesForTab,
  templatesForTab,
  type McpResource,
  type McpResourceTemplate,
} from '@core/mcp/resources';
import { PROMPTS, renderPrompt, promptsForTab, promptAllowed, type McpPrompt } from '@core/mcp/prompts';
import { buildInstructions } from '@core/mcp/instructions';
import { currentBrand } from '@core/kernel/branding';
import {
  COMPACT_LIST_TOOLS, LOAD_TOOLSET_TOOL, TOOLSETS, compactList, loadToolset, loadedToolsets, pagingArgs, toolsetOf, withListPaging,
} from '@core/mcp/fast-surface';
import { currentToolName, logDeprecatedTool } from '@core/mcp/deprecated-aliases';

/**
 * THE SOVEREIGN AGENTIC OS — remote MCP server (JSON-RPC 2.0 core).
 *
 * This is the ONE governed MCP surface a user imports into Claude / ChatGPT. It
 * is a pure, transport-free dispatcher (the HTTP/Streamable-HTTP shell lives in
 * `app/api/mcp/route.ts`) so it is trivially unit-testable.
 *
 * GOVERNANCE INVARIANT (inherited, not re-implemented): every tool delegates to
 * the EXACT SAME governed library function the UI + the bespoke `/api` routes
 * call, under the caller's delegated identity — so OPA policy, Langfuse audit and
 * role gates apply unchanged. There is NO privileged path here. The role→tool
 * visibility below is a conservative FLOOR: the underlying governed function is
 * always the real authority and is re-checked on every call (`tools/call` never
 * trusts the client, and re-checks the visibility floor too).
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SERVER_INFO = {
  name: 'sovereign-agentic-os',
  title: 'Sovereign Agentic OS',
  // MCP serverInfo needs a string; an unset build version is said, not invented (WP-05).
  version: config.osVersion || 'unknown',
} as const;

/** serverInfo with the configured product name as the human-facing `title` (`name` is a fixed id). */
export function mcpServerInfo(): { name: string; title: string; version: string } {
  return { ...MCP_SERVER_INFO, title: currentBrand().productName };
}

export type JsonSchema = {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
  /** Short schema-level note for the AI consumer. */
  description?: string;
  /** ≥1 worked example per write tool — an AI reads these to call correctly. */
  examples?: unknown[];
};

/**
 * The OS tabs that expose an MCP tool surface. Each tab gets a filtered view of
 * the ONE registry below (`/api/mcp/<tab>`) — a scoped lens, never a second
 * governance path. The overarching `/api/mcp` endpoint still serves them all.
 */
// `governance` was the first mcp-v2 cross-cutting surface (P0): the approval
// queue + ladder + lineage. The mcp-v2 surfaces wave adds `monitoring`
// (runs/traces, read-only) as a full tab alongside the governance
// READ additions. `platform` lands
// WHEN its tools ship (every declared tab must carry ≥1 tool — the tabs.test invariant).
// `operating-manual` is the Plan-group tab that owns the My/Domain/Company
// Operating Model — its four MCP tools (get/update/list-versions/restore) wrap the
// governed manual store, so the tab now carries a real MCP surface. (The tab id + tool
// identifiers keep the `manual` name for wire stability; the product name is "Operating Model".)
export const MCP_TABS = ['software', 'data', 'knowledge', 'workflows', 'agents', 'files', 'metrics', 'dashboards', 'connections', 'governance', 'monitoring', 'operating-manual'] as const;
export type McpTab = (typeof MCP_TABS)[number];
export function isMcpTab(x: string): x is McpTab {
  return (MCP_TABS as readonly string[]).includes(x);
}

/**
 * `meta` is NOT a real tab (no route, no header button) — it tags the cross-cutting
 * discovery tools (`whoami`, `list_capabilities`) so they surface in EVERY per-tab
 * view AND the overarching endpoint. Kept out of {@link MCP_TABS} on purpose.
 */
export type ToolTab = McpTab | 'meta';

export type McpTool = {
  name: string;
  description: string;
  /** Lowest role that may SEE + CALL this tool (the governed fn still re-gates). */
  minRole: Role;
  /** The OS tab this tool lives under (used to build the per-tab MCP view). */
  tab: ToolTab;
  /** Extra tabs this tool ALSO surfaces on (e.g. promotion tools span data+files). */
  extraTabs?: ToolTab[];
  inputSchema: JsonSchema;
  /**
   * C7 / D14 — the MCP `outputSchema` this tool's `structuredContent` conforms to. The
   * spec is emphatic that a server MUST provide structured results matching the schema it
   * declared and a client SHOULD validate, so this is a contract and not documentation.
   * Declared together with {@link McpTool.artifacts}; a tool with neither behaves exactly
   * as before (a text content block only).
   */
  outputSchema?: JsonSchema;
  /**
   * C7 / D14 — project this tool's own return value into the typed chat artifacts the
   * Ask-the-OS drawer renders and an external MCP client receives as `structuredContent`.
   * ONE serialiser for both doors, so the UI and Claude Desktop cannot drift.
   *
   * Must be PURE and must not throw (the dispatcher guards it anyway): a projection of a
   * result the governed `call` already produced, never a second read, never arithmetic. It
   * receives the call's arguments too, so a payload can name the SQL or the metric id the
   * caller asked for.
   */
  artifacts?: (result: unknown, args: Record<string, unknown>) => ChatArtifact[];
  call: (user: CurrentUser, args: Record<string, unknown>) => Promise<unknown>;
  /**
   * Optional: whether the tool is ADVERTISED right now (`tools/list`, `list_capabilities`). A tool behind a switch that
   * is off (the App Builder) is left out of the catalogue so it reads exactly as before; a direct call still reaches it
   * and gets its typed refusal. Absent ⇒ always listed.
   */
  listed?: () => boolean;
};

/** Is this tool advertised now (see `McpTool.listed`)? */
export const isListed = (t: Pick<McpTool, 'listed'>): boolean => (t.listed ? t.listed() : true);

function rank(role: Role): number {
  return ROLES.indexOf(role);
}

export function roleCanUse(role: Role, minRole: Role): boolean {
  return rank(role) >= rank(minRole);
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// os-ui 0.6.133: the CODED-app-only tools. When the platform admin has coded apps OFF
// (the default), these are NOT advertised as available in list_capabilities (they are
// listed as gated with an honest reason) and fail-closed if called — Declarative
// authoring (set_app_spec / get_app_spec / generate) stays fully available. `commit`
// is the raw code-write path; the coded FRAMING of create_software (kind:'code') is
// enforced in createApp, so create_software itself stays advertised (a spec app uses it).
// #28: `commit` itself moved to lib/experimental/mcp/platform-tools.ts; this
// name-set stays here since list_capabilities gates across all of ALL_MCP_TOOLS.
const CODED_ONLY_TOOLS = new Set(['commit']);

// --- Agents tab (read-only system inventory) -----------------------------------
const agentTools: McpTool[] = [
  {
    name: 'list_agent_systems',
    description:
      'List the agent systems you can see (also called: AI teams, assistant teams) — My · Domain · Company. Path: DISCOVERY for the Agents golden path. After: get_agent_system, run_agent_system. Governance: read-only, scoped to your identity — the same visibility rule as the Agents tab.',
    minRole: 'creator',
    tab: 'agents',
    inputSchema: withLifecycleArg({ type: 'object', properties: {}, examples: [{}] }),
    call: async (user, args) =>
      lifecycleView('agent', args, listSystems({ id: user.id, domains: user.domains, role: user.role })),
  },
];

// --- Discovery (meta) tools — make the OS legible to an AI consumer ------------
/**
 * A plain-language read of what a role can / cannot do (4 roles: creator < builder <
 * domain_admin < admin). Every sentence is DERIVED from the rule that enforces it, so the
 * text cannot drift from the gate (`core/mcp/claims.test.ts` pins this):
 *   - approving a My→Domain promotion and certifying to Company: `canPromote` (session.ts),
 *     the same predicate the promotion ladder uses;
 *   - administering users: the tenant Admin only, because every Users & Access route goes
 *     through `adminCtx()` → `requireAdmin()` (app/api/platform-admin/_ctx.ts).
 */
function capabilitySummary(role: Role): { can: string[]; cannot: string[] } {
  const approveDomain = canPromote(role, 'Personal');
  const certify = canPromote(role, 'Shared');
  const userAdmin = role === 'admin';
  return {
    can: [
      'create datasets, files, knowledge workflows, metrics, dashboards and agent systems in your own domain(s)',
      'build, document and query your own work',
      'file a promotion request (request_promotion) to share your work with your domain',
      ...(roleCanUse(role, 'builder') ? ['approve software deploys (decide_deploy)'] : []),
      ...(approveDomain ? ['approve My→Domain promotions in your domain(s) (approve_promotion)'] : []),
      ...(certify ? ['certify to Company (the cross-domain marketplace)'] : []),
      ...(userAdmin ? ['administer users tenant-wide, including appointing domain admins'] : []),
    ],
    cannot: [
      ...(!approveDomain ? ['approve a My→Domain promotion — a Domain admin of that domain decides it (file the request and hand off)'] : []),
      ...(!certify ? ['certify to Company — that is Admin-only'] : []),
      ...(!userAdmin ? ['administer users — that is the tenant Admin (Platform → Users & Access)'] : []),
    ],
  };
}

const discoveryTools: McpTool[] = [
  {
    name: 'whoami',
    tab: 'meta',
    minRole: 'creator',
    description:
      'Return the caller’s delegated identity (id, name, role, domains) and a plain-language read of what this role can and cannot do. Purpose: call it before BUILDING or PROMOTING (a plain question needs no whoami — call the read tool). After: list_capabilities, get_guide. Governance: every tool runs AS this user.',
    inputSchema: { type: 'object', properties: {}, examples: [{}] },
    call: async (user) => ({
      id: user.id,
      name: user.name,
      role: user.role,
      domains: user.domains,
      ...capabilitySummary(user.role),
    }),
  },
  {
    name: 'list_capabilities',
    tab: 'meta',
    minRole: 'creator',
    description:
      'List every OS tool with its tab, role floor and toolset, split into what THIS caller can call now vs. what is gated (and why). Purpose: the map to read before a multi-step build across tabs. On the external door, a tool in a toolset is callable after load_toolset({name}). Governance: read-only; the floor is re-checked on every call.',
    inputSchema: { type: 'object', properties: {}, examples: [{}] },
    call: async (user) => {
      const rows = ALL_MCP_TOOLS.filter(isListed).map((t) => ({
        name: t.name,
        tab: t.tab,
        minRole: t.minRole,
        // The toolset a client loads with `load_toolset` to call it on the external door; null = core.
        toolset: toolsetOf(t),
        description: t.description,
      }));
      // os-ui 0.6.133: when coded apps are OFF, the coded-only tools are advertised as
      // GATED (with an honest reason), never as available — Declarative authoring stays open.
      await ensureSettingsHydrated(); // restore the persisted flag before advertising availability
      const coded = codedAppsEnabled();
      const codedGated = (name: string) => !coded && CODED_ONLY_TOOLS.has(name);
      const available = rows.filter((r) => roleCanUse(user.role, r.minRole) && !codedGated(r.name));
      const gated = rows
        .filter((r) => !roleCanUse(user.role, r.minRole) || codedGated(r.name))
        .map((r) => ({
          ...r,
          reason: codedGated(r.name)
            ? 'coded (custom) apps are disabled by the platform administrator — use Declarative authoring (set_app_spec)'
            : `requires ${r.minRole}; you are ${user.role}`,
        }));
      return {
        role: user.role,
        availableCount: available.length,
        available,
        gated,
        // A client fetches its tool manifest at connect: a tool listed here but not callable
        // in your client means your MCP session predates it — reconnect the MCP server to refresh.
        note: "If a tool listed here isn't callable in your client, your MCP session predates it — reconnect the MCP server to refresh the tool list.",
      };
    },
  },
];

// #28: these 3 clusters used to be inline in server.ts, ahead of everything
// else in ALL_MCP_TOOLS — pulled by name (not the flatMap order below) so
// order-sensitive consumers (e.g. grantedToolSpecs) see the same position.
const platformTools = getBundleTools('platform-tools');
const crossTools = getBundleTools('data-query');

const knowledgeTools = getBundleTools('knowledge-search');
const PINNED_NAMES = new Set([...platformTools, ...crossTools, ...knowledgeTools].map((t) => t.name));

// #28: every non-base tool now comes ONLY from the registry (real flag-gating -
// write-tools.ts/discovery-tools.ts/governanceTools's old unconditional compat
// spreads are gone). A bundle whose feature flag is off simply isn't here.
const REGISTRY_TOOLS = getRegisteredTools().filter((t) => !PINNED_NAMES.has(t.name));

export const ALL_MCP_TOOLS: McpTool[] = [
  ...platformTools,
  ...crossTools,
  ...knowledgeTools,
  ...agentTools,
  ...REGISTRY_TOOLS,
  ...discoveryTools,
];

/**
 * The subset of the registry that lives under one tab (the per-tab MCP view). The
 * cross-cutting `meta` discovery tools are ALWAYS included so `whoami` /
 * `list_capabilities` work on every per-tab endpoint too.
 */
export function toolsForTab(tab: McpTab, tools: McpTool[] = ALL_MCP_TOOLS): McpTool[] {
  return tools.filter((t) => t.tab === tab || t.tab === 'meta' || t.extraTabs?.includes(tab));
}

/**
 * The role-scoped, wire-shaped tool list for `tools/list` (no internals leak).
 *
 * `outputSchema` rides along when the tool declares one (C7) — the MCP spec's own field, so
 * a client can validate the `structuredContent` it will be handed. A tool that declares
 * none is serialised exactly as before (the key is absent, not null).
 */
export function listToolsForRole(
  role: Role,
  tools: McpTool[] = ALL_MCP_TOOLS,
): { name: string; description: string; inputSchema: JsonSchema; outputSchema?: JsonSchema }[] {
  return tools
    .filter((t) => roleCanUse(role, t.minRole) && isListed(t))
    .map(({ name, description, inputSchema, outputSchema }) => ({
      name,
      description,
      inputSchema,
      ...(outputSchema ? { outputSchema } : {}),
    }));
}

// --- JSON-RPC 2.0 dispatch -----------------------------------------------------

export type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

export type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

function ok(id: string | number | null | undefined, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

/** The MCP resource-not-found error (-32002), carrying the uri in `data`. */
function rpcResourceNotFound(id: string | number | null | undefined, uri: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, error: { code: -32002, message: `Resource not found: ${uri || '(none)'}`, data: { uri } } };
}

/**
 * Optional per-endpoint scoping. The overarching `/api/mcp` passes nothing (→ the
 * full registry + generic serverInfo); a per-tab `/api/mcp/<tab>` passes that
 * tab's filtered tool subset, a per-tab serverInfo, and its CONTEXT.md as MCP
 * `instructions`. It is a lens, NOT a second governance path — every tools/call
 * still routes through the same governed function and is re-gated by role.
 */
export type HandleRpcOptions = {
  tools?: McpTool[];
  resources?: McpResource[];
  resourceTemplates?: McpResourceTemplate[];
  prompts?: McpPrompt[];
  serverInfo?: { name: string; title: string; version: string };
  instructions?: string;
  /**
   * The FAST EXTERNAL SURFACE (`core/mcp/fast-surface.ts`) — set only by the HTTP door the user's
   * MCP client connects to. A small core read toolset is listed by default, the rest are named
   * toolsets loaded on demand (`load_toolset` + `notifications/tools/list_changed`), and artifact
   * lists come back as compact pages. Absent for every internal caller (agent runs, the Home chat,
   * the UI), which keep the full registry and the original payloads.
   */
  fast?: {
    /** Identifies the MCP session (`Mcp-Session-Id`, else a token-derived key); bound to the user. */
    sessionKey: string;
    /** Receives server→client notifications raised by a call (the transport decides how to send). */
    notify?: (notification: { jsonrpc: '2.0'; method: string }) => void;
  };
};

/** The role-scoped wire list for `resources/list` (no `read` fn / internals leak). */
export function listResourcesForRole(
  role: Role,
  resources: McpResource[] = RESOURCES,
): { uri: string; name: string; title: string; description: string; mimeType: string; annotations: { audience: string[]; priority?: number } }[] {
  return resources
    .filter((r) => roleCanUse(role, r.minRole))
    .map((r) => ({
      uri: r.uri,
      name: r.name,
      title: r.title,
      description: r.description,
      mimeType: r.mimeType,
      annotations: { audience: ['assistant'], ...(r.priority !== undefined ? { priority: r.priority } : {}) },
    }));
}

/** The wire list for `resources/templates/list`. */
export function listResourceTemplatesForRole(
  role: Role,
  templates: McpResourceTemplate[] = RESOURCE_TEMPLATES,
): { uriTemplate: string; name: string; title: string; description: string; mimeType: string }[] {
  return templates
    .filter((r) => roleCanUse(role, r.minRole))
    .map((r) => ({ uriTemplate: r.uriTemplate, name: r.name, title: r.title, description: r.description, mimeType: r.mimeType }));
}

/** The wire list for `prompts/list`. */
export function listPromptsForRole(
  role: Role,
  prompts: McpPrompt[] = PROMPTS,
): { name: string; title: string; description: string; arguments: { name: string; description: string; required?: boolean }[] }[] {
  return prompts
    .filter((p) => roleCanUse(role, p.minRole))
    .map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments }));
}

/**
 * Match a concrete `resources/read` uri against the exact resources + the
 * templates ({id}). Returns a resolver bound to the caller, or null if no
 * registered uri matches (→ -32002, indistinguishable from "not visible").
 */
function resolveResourceUri(
  uri: string,
  resources: McpResource[],
  templates: McpResourceTemplate[],
): { minRole: Role; mimeType: string; read: (user: CurrentUser) => Promise<string> } | null {
  const exact = resources.find((r) => r.uri === uri);
  if (exact) return { minRole: exact.minRole, mimeType: exact.mimeType, read: exact.read };
  for (const t of templates) {
    // 'sovereign-os://dataset/{id}' → capture the single {id} segment.
    const prefix = t.uriTemplate.replace(/\{[^}]+\}$/, '');
    if (prefix && prefix !== t.uriTemplate && uri.startsWith(prefix)) {
      const idPart = uri.slice(prefix.length);
      if (idPart && !idPart.includes('/')) {
        return { minRole: t.minRole, mimeType: t.mimeType, read: (user) => t.read(user, { id: idPart }) };
      }
    }
  }
  return null;
}

/**
 * Handle a single JSON-RPC request under the caller's delegated identity.
 * Returns the response object, or `null` for a notification (no reply expected).
 */
export async function handleRpc(
  user: CurrentUser,
  req: JsonRpcRequest,
  opts: HandleRpcOptions = {},
): Promise<JsonRpcResponse | null> {
  const id = req?.id ?? null;
  const method = req?.method;
  // `load_toolset` exists only on the fast external door; it is never in the registry agents use.
  const baseTools = opts.tools ?? ALL_MCP_TOOLS;
  const tools = opts.fast ? [...baseTools, LOAD_TOOLSET_TOOL] : baseTools;
  const resources = opts.resources ?? RESOURCES;
  const resourceTemplates = opts.resourceTemplates ?? RESOURCE_TEMPLATES;
  const prompts = opts.prompts ?? PROMPTS;

  // Notifications (e.g. notifications/initialized) get no response body.
  if (typeof method === 'string' && method.startsWith('notifications/')) return null;

  // Hydrate the durable-mirrored stores BEFORE any read/write — the same seam the
  // HTTP routes get via their server boundaries (requirePrincipal → ensureHydrated).
  // Without this, a fresh pod's first MCP call would see an EMPTY registry even
  // though the mirror has the data. Idempotent + graceful (offline → in-memory).
  if (method === 'tools/call' || method === 'resources/read') {
    // #28: non-base stores hydrate via their bundle's own `hydrate` hook now;
    // agents is base, kept as a direct call.
    await Promise.all([agentsHydrated(), hydrateAllBundles()]);
  }

  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        // Declare all three primitives. `tools.listChanged` is promised ONLY on the fast external
        // door, where load_toolset really changes the list and raises the notification.
        capabilities: {
          tools: { listChanged: !!opts.fast },
          resources: {},
          prompts: { listChanged: false },
        },
        serverInfo: opts.serverInfo ?? mcpServerInfo(),
        // Instructions ALWAYS present — orientation reaches the model before any
        // call. A per-tab endpoint passes its own; the overarching one defaults
        // to the full orientation.
        instructions: opts.instructions ?? buildInstructions(),
      });

    case 'ping':
      return ok(id, {});

    case 'tools/list': {
      if (!opts.fast) return ok(id, { tools: listToolsForRole(user.role, tools) });
      const loaded = loadedToolsets(opts.fast.sessionKey, user.id);
      const visible = tools.filter((t) => {
        const set = toolsetOf(t);
        return set === null || loaded.has(set);
      });
      return ok(id, {
        tools: listToolsForRole(user.role, visible).map((t) =>
          COMPACT_LIST_TOOLS.includes(t.name) ? { ...t, inputSchema: withListPaging(t.inputSchema) } : t,
        ),
      });
    }

    case 'resources/list':
      return ok(id, { resources: listResourcesForRole(user.role, resources) });

    case 'resources/templates/list':
      return ok(id, { resourceTemplates: listResourceTemplatesForRole(user.role, resourceTemplates) });

    case 'resources/read': {
      const uri = str((req.params ?? {}).uri);
      const match = resolveResourceUri(uri, resources, resourceTemplates);
      // Unknown, out-of-scope, or role-denied → the SAME -32002. A denial is
      // indistinguishable from "not found" (no existence leak), mirroring tools.
      if (!match || !roleCanUse(user.role, match.minRole)) {
        return rpcResourceNotFound(id, uri);
      }
      try {
        const text = await match.read(user);
        return ok(id, { contents: [{ uri, mimeType: match.mimeType, text }] });
      } catch (e) {
        // A governed 404 (id you cannot see) is a resource-not-found, not a crash.
        const status = (e as { status?: number }).status;
        if (status === 404 || status === 403) return rpcResourceNotFound(id, uri);
        return rpcError(id, -32603, (e as Error).message || 'resources/read failed');
      }
    }

    case 'prompts/list':
      return ok(id, { prompts: listPromptsForRole(user.role, prompts) });

    case 'prompts/get': {
      const params = req.params ?? {};
      const name = str(params.name);
      const prompt = prompts.find((p) => p.name === name && roleCanUse(user.role, p.minRole));
      if (!prompt) return rpcError(id, -32602, `Prompt not available: ${name || '(none)'}`);
      const args = (params.arguments as Record<string, string>) ?? {};
      // Validate required args (a prompt renders TEXT only — it never executes).
      const missing = prompt.arguments.filter((a) => a.required && !str(args[a.name]).trim());
      if (missing.length) {
        return rpcError(id, -32602, `Missing required argument(s): ${missing.map((m) => m.name).join(', ')}`);
      }
      if (!(await promptAllowed(prompt, user))) {
        return rpcError(id, -32003, `Forbidden: ${prompt.name} starts a write the policy does not allow you (or the policy engine did not answer)`);
      }
      return ok(id, { description: prompt.description, messages: renderPrompt(prompt, user, args) });
    }

    case 'tools/call': {
      const params = req.params ?? {};
      const name = str(params.name);
      const args = (params.arguments as Record<string, unknown>) ?? {};
      // A DEPRECATED name (`author_knowledge` → `author_workflow`, …) is resolved to the current
      // tool and logged; it runs the same governed handler, so nothing is widened. It is never
      // listed, so only a client that still holds the old name reaches this.
      const current = currentToolName(name);
      let tool = tools.find((t) => t.name === name);
      if (!tool && current) {
        tool = tools.find((t) => t.name === current);
        if (tool) logDeprecatedTool(name, current, 'mcp', user.id);
      }
      // An unknown / out-of-scope tool stays a JSON-RPC error (don't even hint at
      // tools this endpoint doesn't serve).
      if (!tool) return rpcError(id, -32602, `Tool not available: ${name || '(none)'}`);
      // Re-check the role floor on every call — never trust the client. A denial is a
      // TYPED forbidden content block (the client named this tool, so this is a hint,
      // not a leak): the AI learns exactly what role it needs.
      if (!roleCanUse(user.role, tool.minRole)) {
        return toolError(id, {
          code: 'forbidden',
          reason: `${tool.name} requires ${tool.minRole}; you are ${user.role}`,
          hint: `Ask a ${tool.minRole} to run it, or keep your work Personal.`,
        });
      }
      // THE FAST DOOR'S TOOLSET GATE. A tool outside the core set is callable only once its toolset
      // is loaded in this session. This is the control, not the list: a client that guesses a name
      // is refused here, with the one call that fixes it.
      if (opts.fast) {
        const set = toolsetOf(tool);
        if (set === null && tool.name === 'load_toolset') return loadToolsetCall(id, user, args, tools, opts.fast);
        if (set !== null && !loadedToolsets(opts.fast.sessionKey, user.id).has(set)) {
          return toolError(id, {
            code: 'toolset_not_loaded',
            reason: `${tool.name} is in the "${set}" toolset, which is not loaded in this session`,
            hint: `Call load_toolset {"name":"${set}"}, then call ${tool.name} again. Reading and finding (list_*, get_*, search_*, query_*, find) never needs a toolset.`,
          });
        }
      }
      try {
        // Part D: every tool call runs inside an `mcp:<tool>` request-surface scope, so a write it
        // causes is committed to the domain repo as `… — via mcp:<tool>` (the UI's counterpart is
        // `ui:<route>`, set by `withRoute`). One place, so no tool surface can be forgotten.
        //
        // The ambient request id is CARRIED IN (review L-3): a nested call — the granted-tool
        // executor dispatching through this same door inside an agent run, or a route that
        // already opened a scope — belongs to the request that started it, and minting a second
        // id would split one causal chain across two `OS-Request-Id`s in the git log. The run id
        // (`runWithRunId`) rides along the same way, which is what produces `OS-Run-Id`.
        const ambient = currentSurface();
        // The fast door compacts artifact lists (id, name, domain, scope, status, updated) unless the
        // client asks for `detail: true`; the paging arguments are the door's own, not the tool's.
        const compact = !!opts.fast && COMPACT_LIST_TOOLS.includes(tool.name);
        if (compact) pagingArgs(args); // a bad limit/offset is a typed bad_request before any read
        const callArgs = compact ? withoutPaging(args) : args;
        // A certification decision reads the saved personal-data rule (until read it fails closed to `block`).
        if (tool.name === 'decide_approval') await ensureSettingsHydrated();
        let result = await runWithSurface(`mcp:${tool.name}`, () => tool.call(user, callArgs), ambient?.requestId);
        if (compact && !pagingArgs(args).detail) result = compactList(result, args);
        // C7 / D14 — a tool that declares an artifact projection also returns it as
        // `structuredContent`, conforming to the `outputSchema` it advertised. The text
        // block is unchanged, so every existing client and the model's own view of the
        // result are byte-identical. The projection is PURE but belt-and-braces guarded:
        // a bug in a renderer payload must never turn a successful governed read into an
        // error, so a throwing projection degrades to "no artifacts" and the answer stands.
        const artifacts = projectArtifacts(tool, result, args);
        return ok(id, {
          content: [{ type: 'text', text: safeText(result, !opts.fast) }],
          ...(artifacts === undefined ? {} : { structuredContent: { artifacts } }),
        });
      } catch (e) {
        // Governance denials + execution failures surface as a TYPED MCP tool error
        // (isError + structuredContent) — model-readable, actionable, NEVER a crash.
        return toolError(id, structuredError(e));
      }
    }

    default:
      return rpcError(id, -32601, `Method not found: ${method ?? '(none)'}`);
  }
}

function withoutPaging(args: Record<string, unknown>): Record<string, unknown> {
  const { detail: _d, limit: _l, offset: _o, ...rest } = args;
  return rest;
}

/**
 * `load_toolset` on the fast door: record the toolset for THIS session (bound to this user), tell
 * the transport the tool list changed, and answer with the names that appeared. It only widens the
 * LIST — every tool it reveals still passes the role floor and its governed function when called.
 */
function loadToolsetCall(
  id: string | number | null | undefined,
  user: CurrentUser,
  args: Record<string, unknown>,
  tools: McpTool[],
  fast: NonNullable<HandleRpcOptions['fast']>,
): JsonRpcResponse {
  const name = str(args.name).trim();
  if (!(name in TOOLSETS)) {
    return toolError(id, {
      code: 'bad_request',
      reason: `unknown toolset "${name || '(none)'}"`,
      hint: `Use one of: ${Object.entries(TOOLSETS).map(([k, v]) => `${k} (${v.description})`).join('; ')}.`,
    });
  }
  if (!loadToolset(fast.sessionKey, user.id, name)) {
    return toolError(id, { code: 'forbidden', reason: 'this session belongs to another user', hint: 'Reconnect the MCP server to start your own session.' });
  }
  const added = tools.filter((t) => toolsetOf(t) === name && roleCanUse(user.role, t.minRole)).map((t) => t.name);
  fast.notify?.({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  const payload = {
    loaded: name,
    tools: added,
    note: `${added.length} tool(s) added to this session's tool list (tools/list has changed). Loading widens the list only: every tool still runs as you, role-gated, policy-checked and audited.`,
  };
  return ok(id, { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload });
}

/** A structured, model-readable tool error: `{ error: { code, reason, hint } }`. */
export type ToolError = { code: string; reason: string; hint: string };

function toolError(id: string | number | null | undefined, error: ToolError): JsonRpcResponse {
  return ok(id, {
    content: [{ type: 'text', text: JSON.stringify({ error }) }],
    structuredContent: { error },
    isError: true,
  });
}

/**
 * A transport failure reaching a bundled component (model gateway, warehouse, catalog, tracer).
 * Node's `fetch` throws a bare `TypeError: fetch failed` with the real cause nested, and an
 * aborted request throws an `AbortError` — neither carries an HTTP `status`, so without this both
 * fell into the `error` catch-all and reached the client as an unactionable `fetch failed`
 * (checklist X7, found by `core/mcp/mcp-conformance.test.ts` on `suggest_metrics`). A client can
 * act on `upstream_error`: it is not the caller's arguments and not a governance denial.
 */
function isUpstreamUnreachable(e: unknown): boolean {
  const codes = /(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR)/;
  for (let cur: unknown = e, depth = 0; cur && depth < 5; cur = (cur as { cause?: unknown }).cause, depth++) {
    const err = cur as { name?: string; code?: string; message?: string };
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
    if (typeof err.code === 'string' && codes.test(err.code)) return true;
    const message = typeof err.message === 'string' ? err.message : '';
    if (/^fetch failed$/i.test(message) || codes.test(message) || /socket hang up|network error/i.test(message)) return true;
  }
  return false;
}

/** Map a thrown error (its HTTP-ish `status`) to a typed code + an actionable hint. */
export function structuredError(e: unknown): ToolError {
  const status = (e as { status?: number }).status;
  const reason = (e as Error).message || 'Tool execution failed';
  // THE OFFLINE-MOCK REFUSAL comes FIRST, keyed on the error's own `code` and not on its status:
  // this deployment declined to fabricate, which is a POLICY outcome and not a transport failure
  // (`upstream_error`) nor an unactionable `error`. An agent can route on it — which is the whole
  // point, because on 2026-11-18 a fabricated row and a measured one were the same shape and the
  // agents built on the fabricated one. See `core/kernel/offline-mock.ts`.
  if (isOfflineMockRefused(e)) {
    return {
      code: ENGINE_UNAVAILABLE,
      // The hint carries the REFUSAL'S OWN reason (review M6, 2026-11-18). The first version
      // said "Nothing was written." for every ENGINE_UNAVAILABLE, and that is not true of every
      // refusal site: `publish-server` and `reconcile-server` refuse at the VERIFY step, which
      // runs AFTER the promote CTAS, so a table may well have been created even though the tier
      // was not flipped. A blanket reassurance about state is worse than no reassurance, so each
      // site states its own consequence and this door repeats it rather than overriding it.
      reason,
      hint:
        `${(e as { reason?: string }).reason ?? reason} This deployment refuses to answer with ` +
        'fabricated data, so no figure, row or verdict was invented in place of the real one. ' +
        'Check the component\u2019s health row in Platform \u2192 Overview & Health, then retry \u2014 your ' +
        'arguments are fine.',
    };
  }
  // A literal-safety refusal (strict identifier / strict cron, tabs/data/lib/dbt/literal.ts) keeps
  // its own typed code and names the field, so a client can fix exactly that argument.
  const typed = (e as { code?: unknown; field?: unknown }).code;
  if (status === 400 && (typed === 'invalid_identifier' || typed === 'invalid_cron')) {
    const field = (e as { field?: unknown }).field;
    return {
      code: typed,
      reason,
      hint: `Change ${typeof field === 'string' ? `\`${field}\`` : 'the value'}: identifiers are letters, digits and underscores; a cron is 5 fields like "0 6 * * *".`,
    };
  }
  // The personal-data rule refused a Company certification (tabs/data/lib/personal-data-gate.ts):
  // typed, with the one fix per code, so a client asks the right person for the right thing.
  if (typeof typed === 'string' && typed.startsWith('personal_data_')) {
    const hint =
      typed === 'personal_data_unprotected'
        ? 'Personal-data columns would be readable in clear by every domain. Add a mask or hide for them to the dataset\u2019s grants, or reclassify them (document_dataset with personalData:false) if they are not personal data, then decide again.'
        : typed === 'personal_data_reason_required'
          ? 'Give personalDataReason: why the personal-data situation is accepted (it is recorded in the audit log).'
          : 'Classify the columns (document_dataset with personalData true/false per column), or decide again with personalDataConfirmed:true and a personalDataReason.';
    return { code: typed, reason, hint };
  }
  // The App Builder switch is off (core/kernel/app-builder-flag.ts): every App Builder route and tool refuses with
  // this one typed code and the operator's fix, never a generic `forbidden` that sends the caller after a role.
  if (typed === 'app_builder_disabled') {
    return { code: typed, reason, hint: String((e as { hint?: unknown }).hint ?? 'The App Builder is not enabled on this installation.') };
  }
  // A governed dataset with no domain copy (`NotBuiltError`, tabs/data/lib/store-fqn.ts): typed, and
  // named, so a client re-promotes it instead of retrying or querying the owner's lane.
  if (typed === 'not_built') {
    return { code: 'not_built', reason, hint: 'The dataset is registered as served but its domain table was never written (or was removed). A domain admin re-promotes it to write the domain copy; until then there is no number to read.' };
  }
  // A dataset layer whose Iceberg table is gone from the catalog (or unreadable for this identity),
  // found by the pre-flight probe before a publish / re-materialize ran (tabs/data/lib/table-presence.ts):
  // typed and kept apart, so a client rebuilds the layer for `missing` and asks for access for `denied`.
  if (typed === TABLE_MISSING_CODE) return { code: TABLE_MISSING_CODE, reason, hint: TABLE_MISSING_HINT };
  if (typed === TABLE_DENIED_CODE) return { code: TABLE_DENIED_CODE, reason, hint: TABLE_DENIED_HINT };
  // A Trino SQL error (unknown function, syntax, missing column/table): the caller's SQL is wrong
  // in Trino's dialect. Typed so an agent can fix and retry instead of reading "Unexpected failure".
  const sqlError = trinoSqlError(reason);
  if (sqlError) return { code: sqlError.code, reason, hint: sqlError.hint };
  const code =
    status === 403 ? 'forbidden'
      : status === 404 ? 'not_found'
        : status === 409 ? 'conflict'
          : status === 400 ? 'bad_request'
            : status === undefined && isUpstreamUnreachable(e) ? 'upstream_error'
              : 'error';
  // A refused READ of one item ("Not permitted to view this dataset") is not a role problem: the
  // item is private to its owner or shared to a domain the caller is not in. Say that, so a run's
  // agent (and the person reading its report) asks the owner to share it rather than for a role.
  // Only the per-ITEM refusal ("Not permitted to view this dataset|file|workflow|…"), not e.g.
  // "Not permitted to view knowledge for this domain", which IS about membership.
  const viewRefusal = code === 'forbidden' && /^Not permitted to view this /i.test(reason);
  const hint =
    viewRefusal
      ? 'You cannot see this item — it is private to its owner or not shared with a domain you belong to. A higher role does not help: ask its owner to share it to your domain, or remove it from the grants.'
      : code === 'forbidden'
      ? 'This needs a higher role or a domain you belong to — ask a Builder/Admin, or keep it Personal.'
      : code === 'not_found'
        ? 'Check the id — call list_capabilities or the tab’s list tool first.'
        : code === 'conflict'
          ? 'The item is not in a state that allows this call — it may already be done, or it may be blocked. Read `reason` and the item’s current state before telling the user it succeeded.'
          : code === 'bad_request'
            ? 'Check your arguments against the tool’s inputSchema (each carries an example).'
            : code === 'upstream_error'
              ? 'A component this tool depends on is unreachable (model gateway, warehouse, catalog). Check Platform → Overview & Health for its health row, then retry — your arguments are fine.'
              : 'Unexpected failure — retry, or inspect `reason`.';
  return { code, reason, hint };
}

/**
 * Run a tool's artifact projection defensively.
 *
 * A tool that declares an `outputSchema` MUST return `structuredContent` conforming to it —
 * the MCP spec is explicit, and a client that validates would otherwise treat the absent
 * field as a protocol violation on exactly the quiet paths (an empty result, a projection
 * bug). So a declaring tool always gets an array, empty if need be; `undefined` is reserved
 * for a tool that declared nothing, which stays byte-identical to before.
 */
function projectArtifacts(
  tool: McpTool,
  result: unknown,
  args: Record<string, unknown>,
): ChatArtifact[] | undefined {
  if (!tool.outputSchema && !tool.artifacts) return undefined;
  if (!tool.artifacts) return [];
  try {
    const list = tool.artifacts(result, args);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** The text block of a result. Pretty-printed by default; the fast external door sends it compact
 *  (indentation is pure token cost to a model and the structure is identical). */
function safeText(result: unknown, pretty = true): string {
  if (typeof result === 'string') return result;
  try {
    return JSON.stringify(result, null, pretty ? 2 : undefined);
  } catch {
    return String(result);
  }
}
