#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
# =============================================================================
# assistant-tools-chart.test.sh — osUI.assistant.tools reaches os-ui as ASSISTANT_TOOLS_*.
# =============================================================================
#   bash scripts/tests/assistant-tools-chart.test.sh
#
# Renders the chart (no cluster) and asserts:
#   * unset (the default): no ASSISTANT_TOOLS_* env (the code default, compact, applies);
#   * mode/allow/deny render as ASSISTANT_TOOLS_MODE / _ALLOW / _DENY (lists comma-joined), in os-ui AND the worker;
#   * negative twin: an unknown mode fails the render naming the value.
# Skips (exit 0) without helm or the subchart .tgz files — but FAILS when CI is set.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
. scripts/tests/assert.sh
CHART=charts/sovereign-agentic-os
skip() {
  if [ -n "${CI:-}" ]; then echo "assistant-tools-chart: $1 — FAILING because CI is set"; exit 1; fi
  echo "assistant-tools-chart: $1 — SKIPPED"; exit 0
}
command -v helm >/dev/null 2>&1 || skip "helm not on PATH"
ls "$CHART"/charts/*.tgz >/dev/null 2>&1 || skip "chart dependencies not built"
render() { out=$(helm template t "$CHART" "$@" 2>&1); rc=$?; }
OSUI=(--show-only templates/base/os-ui/os-ui.yaml)

echo "1. unset: no env"
render "${OSUI[@]}"
rc_is "renders" 0
absent "no ASSISTANT_TOOLS_MODE" "ASSISTANT_TOOLS_" "$out"

echo "2. mode + allow + deny"
render "${OSUI[@]}" --set osUI.assistant.tools.mode=minimal --set 'osUI.assistant.tools.allow={whoami,find,query_data}' --set 'osUI.assistant.tools.deny={delete}'
rc_is "renders" 0
check "mode" 'value: "minimal"' "$(printf '%s\n' "$out" | grep -A1 -- '- name: ASSISTANT_TOOLS_MODE')"
check "allow, comma-joined" 'value: "whoami,find,query_data"' "$(printf '%s\n' "$out" | grep -A1 -- '- name: ASSISTANT_TOOLS_ALLOW')"
check "deny" 'value: "delete"' "$(printf '%s\n' "$out" | grep -A1 -- '- name: ASSISTANT_TOOLS_DENY')"

echo "3. the worker gets it too (run path env)"
render --show-only templates/base/os-ui/os-ui-worker.yaml --set osUI.worker.enabled=true --set osUI.assistant.tools.mode=minimal
rc_is "renders" 0
check "worker mode" "ASSISTANT_TOOLS_MODE" "$out"

echo "4. negative twin: an unknown mode fails the render"
render "${OSUI[@]}" --set osUI.assistant.tools.mode=tiny
rc_is "refuses" 1
check "names the value" 'osUI.assistant.tools.mode must be full, compact or minimal (got "tiny")' "$out"

finish assistant-tools-chart
