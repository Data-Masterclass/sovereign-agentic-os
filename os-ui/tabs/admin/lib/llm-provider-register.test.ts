/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * AREA:       admin / tests
 * FEATURE:    Add a provider sends LiteLLM the right provider and model limits.
 * USER STORY: As an admin adding an Ollama embedding model or a model LiteLLM does not know, I get a
 *             registration that works and carries the context window I typed.
 * ARCHITECTURE:
 *   The exact `/model/new` and `/health/test_connection` payloads the Add-a-provider flow sends to
 * LiteLLM (pilot feedback, Nov 2026, kind + Ollama on CPU):
 *   - an Ollama EMBEDDING model is registered and tested under LiteLLM's `ollama` provider, because
 *     `ollama_chat` has no embedding route ("Unmapped LLM provider … ollama_chat"); a chat model
 *     keeps `ollama_chat` (negative twin);
 *   - optional max input / output tokens land in `model_info` (max_input_tokens, max_output_tokens
 *     and the legacy max_tokens), are omitted when blank, and a non-positive / non-integer value is
 *     refused before anything reaches LiteLLM.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerProviderModel, testProviderConnection, type GatewayIo } from '@tabs/admin/lib/llm-providers';

function recordingIo(): { io: GatewayIo; calls: { path: string; body: Record<string, unknown> }[] } {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const io: GatewayIo = {
    get: async () => ({ ok: true, data: undefined as never }),
    post: async <T,>(path: string, body: unknown) => {
      calls.push({ path, body: body as Record<string, unknown> });
      return { ok: true, data: (path === '/health/test_connection' ? { status: 'success' } : {}) as T };
    },
    models: async () => ({ ok: true, data: [] }),
  };
  return { io, calls };
}

const base = { preset: 'ollama', connection: 'ollama-local', alias: 'local-model' };
const litellmModel = (c: { body: Record<string, unknown> }) => (c.body.litellm_params as { model: string }).model;
const modelInfo = (c: { body: Record<string, unknown> }) => c.body.model_info as Record<string, unknown>;

test('Ollama embedding model registers under the `ollama` provider (ollama_chat cannot embed)', async () => {
  const { io, calls } = recordingIo();
  const r = await registerProviderModel({ ...base, model: 'nomic-embed-text', mode: 'embedding' }, io);
  assert.equal(r.ok, true);
  assert.equal(litellmModel(calls[0]), 'ollama/nomic-embed-text');
  assert.equal(modelInfo(calls[0]).mode, 'embedding');
});

test('Ollama embedding model is TESTED under `ollama` too', async () => {
  const { io, calls } = recordingIo();
  const r = await testProviderConnection({ preset: 'ollama', connection: 'ollama-local', model: 'nomic-embed-text', mode: 'embedding' }, io);
  assert.equal(r.ok, true);
  assert.equal(litellmModel(calls[0]), 'ollama/nomic-embed-text');
  assert.equal(calls[0].body.mode, 'embedding');
});

test('NEGATIVE TWIN — an Ollama chat model keeps `ollama_chat`; other presets are unaffected by mode', async () => {
  const { io, calls } = recordingIo();
  await registerProviderModel({ ...base, model: 'gemma3:4b', mode: 'chat' }, io);
  await registerProviderModel({ ...base, model: 'gemma3:4b' }, io);
  await registerProviderModel({ preset: 'openai-compatible', connection: 'vllm', alias: 'emb', model: 'bge-m3', mode: 'embedding' }, io);
  assert.equal(litellmModel(calls[0]), 'ollama_chat/gemma3:4b');
  assert.equal(litellmModel(calls[1]), 'ollama_chat/gemma3:4b');
  assert.equal(litellmModel(calls[2]), 'openai/bge-m3');
});

test('max input / output tokens are written into model_info', async () => {
  const { io, calls } = recordingIo();
  const r = await registerProviderModel({ ...base, model: 'gemma3:4b', maxInputTokens: '32768', maxOutputTokens: 4096 }, io);
  assert.equal(r.ok, true);
  const info = modelInfo(calls[0]);
  assert.equal(info.max_input_tokens, 32768);
  assert.equal(info.max_output_tokens, 4096);
  assert.equal(info.max_tokens, 4096);
});

test('NEGATIVE TWIN — blank limits send no limit keys; a bad limit is refused before LiteLLM is called', async () => {
  const { io, calls } = recordingIo();
  await registerProviderModel({ ...base, model: 'gemma3:4b', maxInputTokens: '', maxOutputTokens: null }, io);
  const info = modelInfo(calls[0]);
  for (const k of ['max_input_tokens', 'max_output_tokens', 'max_tokens']) assert.equal(k in info, false, k);
  for (const bad of ['0', '-1', '1.5', 'lots', '1e300', 1e300, '9007199254740993']) {
    const r = await registerProviderModel({ ...base, model: 'gemma3:4b', maxInputTokens: bad }, io);
    assert.equal(r.ok, false, bad);
    if (!r.ok) assert.equal(r.status, 400);
  }
  assert.equal(calls.length, 1, 'no refused registration reached LiteLLM');
});
