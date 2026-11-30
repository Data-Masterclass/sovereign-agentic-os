# The assistant (Home chat and the in-tab assistant)

The assistant is the in-process agent loop in os-ui (`os-ui/core/runtime/agent-loop.ts`). Every model call goes
through LiteLLM; every tool call goes through the governed door (role floor, confirm gate, OPA). This page covers
the two settings that matter for **slow local models**; timeouts are in
[litellm.md, "Timeouts for slow models"](litellm.md).

## Slow local models (CPU Ollama and the like)

### The tool block: `osUI.assistant.tools`

Each call carries the definitions of the tools offered to the model. A small model on CPU reads them on every call,
and Ollama adds them to the prompt in full. Measured on the registry of this release (wire JSON as LiteLLM receives
it, plus the TOOLS prompt block; tokens ~ chars/4; `chat-tools-policy.test.ts` prints these):

| mode | tools offered (creator, no tab) | chars | ~tokens | with the Data tab open |
| --- | --- | --- | --- | --- |
| `full` | every tool the role may use (117) | 176,318 | ~44,100 | same |
| `compact` (default) | 22 core read/find tools + `enable_tools` | 22,860 | ~5,700 | 45 tools, ~15,200 |
| `minimal` | 6 find/read tools + `enable_tools` | 3,679 | ~920 | same (no tab tools up front) |

```yaml
osUI:
  assistant:
    tools:
      mode: minimal          # full | compact | minimal; empty = compact
      allow: []              # only these tool names may be offered or loaded (empty = no limit)
      deny: [delete, retire] # never offered or loaded
```

Rendered as `ASSISTANT_TOOLS_MODE`, `ASSISTANT_TOOLS_ALLOW`, `ASSISTANT_TOOLS_DENY` in os-ui and os-ui-worker
(`os-ui/core/runtime/chat-tools.ts`). An unknown mode fails the chart render; set directly in the env, it falls back to
`compact` with a warning.

- **`minimal`** offers `whoami`, `find`, `get_guide`, `query_data`, `search_knowledge`, `search_files` (those the
  role has), no tab tools up front, and cuts each description to its first sentence. Everything else stays one
  `enable_tools({"toolsets":[...]})` call away, and the prompt lists the toolset names only.
- **Where it applies.** `mode` shapes the assistant (Home and in-tab chat, `agent-loop.ts`) only. `allow` / `deny`
  apply to the assistant, its save-as turn (one fixed tool), and the tab agents (`runTabAgent`: agent chat and app
  chat). A tab agent keeps its tab's fixed tool set: it has no `enable_tools`, so a smaller mode would leave it unable
  to act. Agent systems (the engine) offer their own specified tools and are not covered.
- **`allow` / `deny`** apply AFTER the role filter, to what is offered and to what `enable_tools` may load. They can
  only remove tools: a name the role may not use is never offered, whatever `allow` says. A call to a removed tool is
  refused with `tool_disabled: <tool> is disabled by the operator` before the confirm gate, so nothing is parked or
  run.
- **Typos.** At boot os-ui checks every `allow` / `deny` name against the tool registry and logs one warning per
  unknown name (`[assistant] ASSISTANT_TOOLS_DENY names "query_dta", which is not a tool of this build ...`). An
  external connection's tool is per user and not in the registry, so it is reported too; the warning says so.
- **Mandatory: `enable_tools`.** It is read-only (it changes which definitions are offered, not what is allowed) and
  is the only way to reach a toolset; without it a small set would be a dead end. `deny`/`allow` never remove it.
  The lead tool (`delegate_to_worker`, or `escalate_to_strong` in cost-saving mode) is outside this policy.
- Descriptions are not rewritten: `minimal` shortens them mechanically. The biggest saving is the number of tools.

### A model that thinks until its output budget is gone

A reasoning model can spend its whole `max_tokens` on thinking and write nothing. The OS retries ONCE
(`os-ui/core/runtime/reasoning-budget.ts`):

- A model that honours `reasoning_effort` levels: the retry asks for `low` (and raises a tight cap). Unchanged.
- A model whose thinking is only on/off: LiteLLM 1.109.1 maps `low`/`medium`/`high` to Ollama `think: true` and
  `none` to `think: false` (`litellm/llms/ollama/common_utils.py`, `ollama_think`), so `low` changes nothing. For
  these the retry sends `reasoning_effort: none` (thinking off) and raises `max_tokens` toward the model's
  `max_output_tokens`, clamped to `contextWindow − estimated input − safety margin` (the input was budgeted against
  the normal reserve only) and never below the previous cap. A model is treated as on/off when its LiteLLM model is `ollama/...` or `ollama_chat/...`
  (not `gpt-oss`, which Ollama gives real levels), or when its `model_info` sets `supports_reasoning_effort: false`
  (`true` overrides the Ollama detection). Several deployments behind one name count as on/off only if all are.

If the retry is exhausted too, the error (server log, Langfuse, run view) names what to change: `max_output_tokens`
in the model's `model_info` in LiteLLM, or `osUI.modelContextWindows.<role>.maxOutput`, or a model variant with
thinking off; for a level model it also points at `supports_reasoning_effort: false`. The chat user sees the
generic "ran out of room" message.
