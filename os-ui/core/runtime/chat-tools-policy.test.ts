/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * AREA:       runtime
 * FEATURE:    An operator can shrink the assistant's tool block for slow local models (osUI.assistant.tools)
 * USER STORY: As an operator running a small model on CPU I set `minimal` (or allow/deny lists) so a trivial turn does
 *             not carry thousands of tokens of tool definitions, without ever widening what a role may do.
 * ARCHITECTURE: the REAL loader (`createToolLoader`) over the REAL registry (`ALL_MCP_TOOLS`, role-filtered), and the
 *             REAL `runOsAssistant` for the wiring; the model is scripted, the governed dispatch is a spy.
 *             Sizes are measured on the wire shape LiteLLM receives (`tools: [{type:'function', function:{...}}]`).
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CurrentUser } from '@core/kernel/auth';
import type { LlmCall, ToolSpec } from '@core/runtime/agentic';
import { ALL_MCP_TOOLS, listToolsForRole } from '@core/mcp/server';
import {
  createToolLoader, assistantToolsPolicy, toolsetBlock, firstSentence, warnUnknownPolicyTools, CHAT_CORE_TOOLS, CHAT_MINIMAL_TOOLS, ENABLE_TOOLS,
  type AssistantToolsPolicy,
} from '@core/runtime/chat-tools';
import { runOsAssistant, type RpcDispatch } from '@core/runtime/agent-loop';
import { __resetConfirmations } from '@core/policy/confirmations';
import { __setStandardFirstForTests } from '@core/models/roles';

const specsFor = (role: CurrentUser['role']): ToolSpec[] => listToolsForRole(role, ALL_MCP_TOOLS).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as ToolSpec['inputSchema'] }));
const tabOf = (name: string) => ALL_MCP_TOOLS.find((t) => t.name === name)?.tab;
const policy = (env: Record<string, string>): AssistantToolsPolicy => assistantToolsPolicy(env);
const loaderFor = (role: CurrentUser['role'], tab: string | null, env: Record<string, string> = {}) => createToolLoader({ roleTools: specsFor(role), tabOf, tab, policy: policy(env) });
/** The tool block as LiteLLM receives it. */
const wireChars = (specs: ToolSpec[]) => JSON.stringify(specs.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }))).length;
const names = (specs: ToolSpec[]) => specs.map((t) => t.name);

test('size: minimal < compact < full, measured on the wire (tool block + the TOOLS prompt block), for each role and tab', (t) => {
  const rows: string[] = [];
  for (const role of ['creator', 'admin'] as const) {
    for (const tab of [null, 'data']) {
      const size = (mode: string) => wireChars(loaderFor(role, tab, { ASSISTANT_TOOLS_MODE: mode }).offered()) + toolsetBlock(mode as 'full').length;
      const [full, compact, minimal] = [size('full'), size('compact'), size('minimal')];
      const count = (mode: string) => loaderFor(role, tab, { ASSISTANT_TOOLS_MODE: mode }).offered().length;
      rows.push(`${role}/${tab ?? 'none'}: full ${count('full')} tools ${full} chars (~${Math.round(full / 4)} tok) | compact ${count('compact')} tools ${compact} chars (~${Math.round(compact / 4)} tok) | minimal ${count('minimal')} tools ${minimal} chars (~${Math.round(minimal / 4)} tok)`);
      assert.ok(minimal < compact, `${role}/${tab}: minimal (${minimal}) < compact (${compact})`);
      assert.ok(compact < full, `${role}/${tab}: compact (${compact}) < full (${full})`);
    }
  }
  for (const r of rows) t.diagnostic(r);
});

test('compact (the default, and an unknown mode) is exactly the previous set: core ∩ role + the current tab + enable_tools', () => {
  for (const env of [{}, { ASSISTANT_TOOLS_MODE: 'tiny' }]) {
    const offered = names(loaderFor('creator', 'data', env).offered());
    const role = specsFor('creator');
    const expected = role.filter((t) => CHAT_CORE_TOOLS.includes(t.name) || tabOf(t.name) === 'data').map((t) => t.name);
    assert.deepEqual(offered, [...expected, ENABLE_TOOLS]);
  }
  assert.equal(assistantToolsPolicy({}).mode, 'compact');
  assert.equal(assistantToolsPolicy({ ASSISTANT_TOOLS_MODE: 'tiny' }).mode, 'compact');
});

test('minimal: only the minimal set up front (no tab tools), first-sentence descriptions; a toolset is still one enable_tools away', () => {
  const l = loaderFor('creator', 'data', { ASSISTANT_TOOLS_MODE: 'minimal' });
  const offered = l.offered();
  assert.deepEqual(names(offered).filter((n) => n !== ENABLE_TOOLS).sort(), specsFor('creator').filter((t) => CHAT_MINIMAL_TOOLS.includes(t.name)).map((t) => t.name).sort());
  assert.equal(l.isLoaded('create_dataset'), false, 'the current tab is not loaded up front');
  for (const s of offered.filter((x) => x.name !== ENABLE_TOOLS)) assert.ok(s.description.length <= 160 && !/[.!?] \S/.test(s.description), `${s.name}: one sentence`);
  const r = l.enable({ toolsets: ['data'] });
  assert.equal(r.isError, false);
  assert.equal(l.isLoaded('create_dataset'), true);
  assert.match(toolsetBlock('minimal'), /Toolsets: data, knowledge/);
  assert.equal(firstSentence('Run SQL. Read-only.'), 'Run SQL.');
});

test('allow/deny only REMOVE: never a tool beyond the role, a denied tool is neither offered nor loadable, enable_tools stays', () => {
  // allow names an admin-only tool for a creator: still not offered (role first)
  const adminOnly = specsFor('admin').map((t) => t.name).find((n) => !specsFor('creator').some((t) => t.name === n));
  assert.ok(adminOnly, 'the registry has an admin-only tool');
  const allowed = loaderFor('creator', null, { ASSISTANT_TOOLS_MODE: 'full', ASSISTANT_TOOLS_ALLOW: `whoami,${adminOnly}` });
  assert.deepEqual(names(allowed.offered()), ['whoami', ENABLE_TOOLS]);
  assert.equal(allowed.isLoaded(adminOnly!), false);
  // deny removes a core tool, and enable_tools cannot load it back
  const denied = loaderFor('creator', null, { ASSISTANT_TOOLS_DENY: 'query_data create_dataset,enable_tools' });
  assert.equal(names(denied.offered()).includes('query_data'), false);
  denied.enable({ toolsets: ['data'] });
  assert.equal(denied.isLoaded('create_dataset'), false);
  assert.equal(denied.isLoaded('get_dataset'), true, 'the rest of the toolset loads');
  assert.ok(names(denied.offered()).includes(ENABLE_TOOLS), 'enable_tools is mandatory: deny ignores it');
  assert.equal(policy({ ASSISTANT_TOOLS_DENY: 'enable_tools' }).deny.has(ENABLE_TOOLS), false);
});

// ------------------------------------------------------------------ wiring: the real assistant turn reads the env
const user: CurrentUser = { id: 'u-policy', name: 'Robin', domains: ['sales'], role: 'creator' };
const reached: string[] = [];
const dispatch: RpcDispatch = async (_u, req) => {
  reached.push(String((req.params as { name?: string }).name));
  return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"ok":true}' }] } };
};
const saved = { ...process.env };
beforeEach(() => { __resetConfirmations(); __setStandardFirstForTests(false); reached.length = 0; });
afterEach(() => { for (const k of ['ASSISTANT_TOOLS_MODE', 'ASSISTANT_TOOLS_ALLOW', 'ASSISTANT_TOOLS_DENY']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

function scripted(sent: string[][], replies: { name?: string }[]): LlmCall {
  let i = 0;
  return async (req) => {
    if (!req.tools) return { content: '1. do it', toolCalls: [] };
    sent.push((req.tools ?? []).map((t) => t.function.name));
    const r = replies[Math.min(i++, replies.length - 1)];
    return r.name ? { content: '', toolCalls: [{ id: `c${i}`, name: r.name, args: {} }] } : { content: 'OK', toolCalls: [] };
  };
}

test('wiring: ASSISTANT_TOOLS_MODE=minimal shrinks what the assistant turn sends; a denied tool is refused before the door', async () => {
  process.env.ASSISTANT_TOOLS_MODE = 'minimal';
  process.env.ASSISTANT_TOOLS_DENY = 'whoami';
  const sent: string[][] = [];
  await runOsAssistant({ user, tab: 'data', messages: [{ role: 'user', content: 'reply only OK' }], llm: scripted(sent, [{ name: 'whoami' }, {}]), dispatch } as Parameters<typeof runOsAssistant>[0]);
  const first = sent[0].filter((n) => n !== ENABLE_TOOLS && n !== 'delegate_to_worker' && n !== 'escalate_to_strong');
  assert.deepEqual(first.sort(), CHAT_MINIMAL_TOOLS.filter((n) => n !== 'whoami' && specsFor('creator').some((t) => t.name === n)).sort());
  assert.ok(sent[0].includes(ENABLE_TOOLS));
  assert.equal(reached.includes('whoami'), false, 'the denied tool never reached the governed door');
});

// ------------------------------------------------------------------ allow/deny on every assistant path; typos warned
test('save-as turn (onlyTools): a denied tool is neither offered nor run', async () => {
  process.env.ASSISTANT_TOOLS_DENY = 'whoami';
  const sent: string[][] = [];
  await runOsAssistant({ user, tab: null, onlyTools: ['whoami'], messages: [{ role: 'user', content: 'save it' }], llm: scripted(sent, [{ name: 'whoami' }, {}]), dispatch } as Parameters<typeof runOsAssistant>[0]);
  assert.equal(sent[0].includes('whoami'), false, 'not offered');
  assert.equal(reached.includes('whoami'), false, 'never reached the governed door');
});

test('NEGATIVE TWIN: save-as turn without a deny still offers and runs its one tool', async () => {
  const sent: string[][] = [];
  await runOsAssistant({ user, tab: null, onlyTools: ['whoami'], messages: [{ role: 'user', content: 'save it' }], llm: scripted(sent, [{ name: 'whoami' }, {}]), dispatch } as Parameters<typeof runOsAssistant>[0]);
  assert.deepEqual(sent[0], ['whoami']);
  assert.ok(reached.includes('whoami'));
});

test('tab agent (runTabAgent: agent chat, app chat): deny removes a tab tool and refuses a call to it; mode does not apply', async () => {
  const { runTabAgent } = await import('@core/runtime/runtime');
  process.env.ASSISTANT_TOOLS_MODE = 'minimal';
  process.env.ASSISTANT_TOOLS_DENY = 'list_datasets';
  const sent: string[][] = [];
  const res = await runTabAgent({ user, tab: 'data', messages: [{ role: 'user', content: 'list my datasets' }], llm: scripted(sent, [{ name: 'list_datasets' }, {}]), dispatch });
  assert.equal(sent[0].includes('list_datasets'), false, 'not offered');
  assert.ok(sent[0].includes('get_dataset'), 'the rest of the tab set is offered (minimal mode does not shrink a tab agent)');
  assert.ok(sent[0].length > CHAT_MINIMAL_TOOLS.length);
  assert.equal(reached.includes('list_datasets'), false, 'never reached the governed door');
  assert.match(JSON.stringify(res.steps), /tool_disabled: list_datasets is disabled by the operator/);
});

test('a typo in allow/deny is warned about once, by name; a real tool name is not', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const known = ALL_MCP_TOOLS.map((x) => x.name);
  const out = warnUnknownPolicyTools(known, policy({ ASSISTANT_TOOLS_DENY: 'query_dta,whoami', ASSISTANT_TOOLS_ALLOW: 'find' }));
  assert.equal(out.length, 1);
  assert.match(out[0], /ASSISTANT_TOOLS_DENY names "query_dta", which is not a tool of this build/);
  assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes('"query_dta"')));
  assert.deepEqual(warnUnknownPolicyTools(known, policy({ ASSISTANT_TOOLS_DENY: 'whoami', ASSISTANT_TOOLS_ALLOW: 'find,enable_tools' })), []);
});
