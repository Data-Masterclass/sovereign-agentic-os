#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
# =============================================================================
# llm-providers-chart.test.sh — the chart side of provider-agnostic LLM setup.
# =============================================================================
#   bash scripts/tests/llm-providers-chart.test.sh
#
# Renders the chart (no cluster) and asserts:
#   * the model gateway reads `litellm-egress-env` (envFrom ConfigMap): HTTP(S)_PROXY = the egress
#     proxy, NO_PROXY covering the in-cluster names it calls (Langfuse, mock-model, query-tool, .svc),
#     and LITELLM_LOCAL_MODEL_COST_MAP (no outbound fetch of the price map at start);
#   * the proxy filter carries `llmProviders.allowHosts`, plus the STACKIT host when
#     stackitPremium.enabled (so the STACKIT profile keeps working with the proxy in the path);
#   * os-ui gets the SAME list as LLM_EGRESS_ALLOWLIST (the flow's pre-check = the proxy's filter);
#   * the shared agent key's `models` carry the access group `llmProviders.accessGroup`, so a model an
#     admin registers into that group is callable without a values edit;
#   * negative twins: llmProviders.viaEgressProxy=false renders an EMPTY env (no proxy), and
#     egressProxy.enabled=false never points the gateway at a proxy that is not deployed;
#   * the gateway rolls when a ConfigMap/Secret this chart renders for it changes (the
#     litellm-config-roll hook's checksum moves with llmProviders.localModels / noProxy, not with
#     an unrelated value); every LiteLLM MCP server is admitted by its target's ingress policy;
#   * osUI.llmChatTimeoutMs reaches os-ui and os-ui-worker, is validated, and may not exceed the
#     LiteLLM router timeout; OS_PROFILE follows global.profile, OS_DOMAIN is a display value and
#     OS_TENANT is never rendered.
# Skips (exit 0) without helm or the subchart .tgz files — but FAILS when CI is set.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
. scripts/tests/assert.sh
CHART=charts/sovereign-agentic-os
skip() {
  if [ -n "${CI:-}" ]; then echo "llm-providers-chart: $1 — FAILING because CI is set"; exit 1; fi
  echo "llm-providers-chart: $1 — SKIPPED"; exit 0
}
command -v helm >/dev/null 2>&1 || skip "helm not on PATH"
ls "$CHART"/charts/*.tgz >/dev/null 2>&1 || skip "chart dependencies not built"

TMPV=$(mktemp); trap 'rm -f "$TMPV"' EXIT
render() {
  local e; e=$(mktemp)
  out=$(helm template t "$CHART" -n agentic-os --skip-schema-validation "$@" 2>"$e"); rc=$?
  [ "$rc" -eq 0 ] || out="$out$(cat "$e")"
  rm -f "$e"
}
inspect() {
  printf '%s' "$out" | PYEXPR="$1" python3 -c '
import json, os, sys, yaml
docs = [d for d in yaml.safe_load_all(sys.stdin) if isinstance(d, dict) and d.get("kind")]
by = {(d["kind"], d["metadata"]["name"]): d for d in docs}
def cm(name): return ((by.get(("ConfigMap", name)) or {}).get("data") or {})
def dep(suffix): return next(x for (k, n), x in by.items() if k == "Deployment" and n.endswith(suffix))
def gw_envfrom():
    c = dep("litellm")["spec"]["template"]["spec"]["containers"][0]
    return [e.get("configMapRef", {}).get("name") for e in c.get("envFrom", []) if "configMapRef" in e]
def osui_env(name):
    c = next(x for x in dep("os-ui")["spec"]["template"]["spec"]["containers"] if x["name"] == "os-ui")
    return next((e.get("value") for e in c.get("env", []) if e["name"] == name), None)
def filt(): return cm("egress-proxy-config").get("filter", "")
def np(name): return by.get(("NetworkPolicy", name))
def np_json(name): return json.dumps(np(name), sort_keys=True)
def db_rule_to():
    for r in (np("litellm-egress") or {}).get("spec", {}).get("egress", []):
        if any(p.get("port") == 5432 for p in r.get("ports", [])): return r.get("to")
    return "no 5432 rule"
def proxy_except():
    for r in (np("allow-egress-proxy-internet") or {}).get("spec", {}).get("egress", []):
        for t in r.get("to", []):
            if "ipBlock" in t: return t["ipBlock"].get("except", [])
    return []
def pol4_excludes_gw():
    exprs = (np("allow-apiserver-egress") or {}).get("spec", {}).get("podSelector", {}).get("matchExpressions", [])
    return any(e["key"] == "app.kubernetes.io/name" and e["operator"] == "NotIn" and "litellm" in e["values"] for e in exprs)
def keyjob():
    return "\n".join(json.dumps(d) for (k, n), d in by.items() if k == "Job" and "agent-key" in n)
def worker_env(name):
    c = next(x for x in dep("os-ui-worker")["spec"]["template"]["spec"]["containers"] if x["name"] in ("os-ui-worker", "worker", "os-ui"))
    return next((e.get("value") for e in c.get("env", []) if e["name"] == name), None)
def roll_sum():
    j = by.get(("Job", "litellm-config-roll"))
    if not j: return "no roll job"
    env = {e["name"]: e.get("value") for e in j["spec"]["template"]["spec"]["containers"][0].get("env", [])}
    return env.get("CHECKSUM")
def roll_target():
    j = by.get(("Job", "litellm-config-roll"))
    env = {e["name"]: e.get("value") for e in j["spec"]["template"]["spec"]["containers"][0].get("env", [])}
    role = by[("Role", "litellm-config-roll")]["rules"]
    return env.get("DEPLOYMENT") == dep("litellm")["metadata"]["name"] and role == [{"apiGroups": ["apps"], "resources": ["deployments"], "resourceNames": [env.get("DEPLOYMENT")], "verbs": ["get", "patch"]}]
def gw_config_sum():
    return dep("litellm")["spec"]["template"]["metadata"].get("annotations", {}).get("checksum/config")
def mcp_unadmitted():
    # Every LiteLLM MCP server URL must point at a Service whose ingress policy admits the gateway.
    cfg = yaml.safe_load(cm(next(n for (k, n) in by if k == "ConfigMap" and n.endswith("litellm-config")))["config.yaml"]) or {}
    bad = []
    for name, srv in (cfg.get("mcp_servers") or {}).items():
        host = (srv.get("url") or "").split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0]
        for (k, n), d in by.items():
            if k != "NetworkPolicy": continue
            sel = d["spec"].get("podSelector", {}).get("matchLabels", {})
            if sel.get("app.kubernetes.io/component") != host or "Ingress" not in d["spec"].get("policyTypes", []): continue
            peers = [p.get("podSelector", {}).get("matchLabels", {}) for r in d["spec"].get("ingress", []) for p in r.get("from", [])]
            if not any(m.get("app.kubernetes.io/name") == "litellm" or m.get("app.kubernetes.io/component") == "litellm" for m in peers):
                bad.append(f"{name}->{host} ({n})")
    return sorted(set(bad))
print(eval(os.environ["PYEXPR"]))' 2>&1
}

echo "default profile"
render
rc_is "renders" 0
check "gateway reads litellm-egress-env" "litellm-egress-env" "$(inspect 'gw_envfrom()')"
check "HTTPS_PROXY is the egress proxy" "http://egress-proxy:3128" "$(inspect 'cm("litellm-egress-env").get("HTTPS_PROXY")')"
check "HTTP_PROXY is the egress proxy" "http://egress-proxy:3128" "$(inspect 'cm("litellm-egress-env").get("HTTP_PROXY")')"
NP=$(inspect 'cm("litellm-egress-env").get("NO_PROXY")')
for n in t-langfuse-web agentic-os-langfuse-web mock-model query-tool .svc .cluster.local localhost; do check "NO_PROXY has $n" "$n" "$NP"; done
absent "NO_PROXY has no empty entry" ",," "$NP"
check "os-ui knows the same NO_PROXY" "mock-model" "$(inspect 'osui_env("LLM_NO_PROXY")')"
check "price map read locally" "True" "$(inspect 'cm("litellm-egress-env").get("LITELLM_LOCAL_MODEL_COST_MAP")')"
check "agent key holds the access group" "os-admin-registered" "$(inspect 'keyjob()')"
absent "no STACKIT host when stackitPremium is off" "onstackit" "$(inspect 'filt()')"

echo "default profile + llmProviders.allowHosts"
render --set 'llmProviders.allowHosts={acme.openai.azure.com,api.mistral.ai}' --set 'llmProviders.noProxy={ollama}'
rc_is "renders" 0
check "a bare in-cluster Service joins NO_PROXY" ",ollama" "$(inspect 'cm("litellm-egress-env").get("NO_PROXY")')"
check "… and os-ui's copy" ",ollama" "$(inspect 'osui_env("LLM_NO_PROXY")')"
check "proxy filter has the Azure host" 'acme\.openai\.azure\.com' "$(inspect 'filt()')"
check "proxy filter has the Mistral host" 'api\.mistral\.ai' "$(inspect 'filt()')"
check "os-ui pre-check list = proxy list" "acme.openai.azure.com" "$(inspect 'osui_env("LLM_EGRESS_ALLOWLIST")')"
check "os-ui pre-check keeps the base allowlist" "github.com" "$(inspect 'osui_env("LLM_EGRESS_ALLOWLIST")')"

echo "STACKIT profile (production shape)"
render -f values.stackit-managed.yaml
rc_is "renders" 0
check "proxy filter has the STACKIT model-serving host" 'api\.openai-compat\.model-serving\.eu01\.onstackit\.cloud' "$(inspect 'filt()')"
check "os-ui pre-check has the STACKIT host" "api.openai-compat.model-serving.eu01.onstackit.cloud" "$(inspect 'osui_env("LLM_EGRESS_ALLOWLIST")')"
check "gateway proxied on STACKIT too" "http://egress-proxy:3128" "$(inspect 'cm("litellm-egress-env").get("HTTPS_PROXY")')"
check "agent key holds the access group" "os-admin-registered" "$(inspect 'keyjob()')"

echo "NEGATIVE TWIN — llmProviders.viaEgressProxy=false"
render --set llmProviders.viaEgressProxy=false
rc_is "renders" 0
check "no proxy env" "None" "$(inspect 'cm("litellm-egress-env").get("HTTPS_PROXY")')"

echo "NEGATIVE TWIN — egressProxy.enabled=false"
render --set egressProxy.enabled=false
rc_is "renders" 0
check "never points at an absent proxy" "None" "$(inspect 'cm("litellm-egress-env").get("HTTPS_PROXY")')"

echo "NetworkPolicy — the gateway cannot go direct (default profile, proxy on)"
render
rc_is "renders" 0
check "gateway excluded from the any-443 policy" "True" "$(inspect 'pol4_excludes_gw()')"
check "litellm-egress policy exists" "litellm-egress" "$(inspect 'np("litellm-egress")["metadata"]["name"]')"
check "selects the gateway pods" '"app.kubernetes.io/name": "litellm"' "$(inspect 'np_json("litellm-egress")')"
check "allows the egress proxy on 3128" '"port": 3128' "$(inspect 'np_json("litellm-egress")')"
check "allows the egress proxy pods" '"app.kubernetes.io/component": "egress-proxy"' "$(inspect 'np_json("litellm-egress")')"
check "allows its database port" '"port": 5432' "$(inspect 'np_json("litellm-egress")')"
absent "no 443-anywhere for the gateway" '"port": 443' "$(inspect 'np_json("litellm-egress")')"
check "5432 only to the in-cluster Postgres pods" "True" "$(inspect 'db_rule_to() == [{"podSelector": {"matchLabels": {"app.kubernetes.io/component": "postgres"}}}]')"
EXC=$(inspect 'proxy_except()')
for c in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16; do check "egress proxy never reaches $c" "'$c'" "$EXC"; done

echo "managed Postgres: the 5432 rule goes to its CIDR"
render --set postgres.enabled=false --set postgres.external.host=pg.example.internal --set postgres.external.cidr=10.20.0.5/32
rc_is "renders" 0
check "5432 only to the managed database CIDR" "True" "$(inspect 'db_rule_to() == [{"ipBlock": {"cidr": "10.20.0.5/32"}}]')"

echo "NEGATIVE TWIN — managed Postgres without a CIDR fails the render (no 5432-anywhere)"
render --set postgres.enabled=false --set postgres.external.host=pg.example.internal
rc_is "fails" 1
check "says what to set" "postgres.external.cidr" "$out"

echo "local model servers (llmProviders.localModels / localModelNamespaces)"
render --set 'llmProviders.localModels={ollama,vllm.models.svc}' --set 'llmProviders.localModelNamespaces={models}'
rc_is "renders" 0
check "local models join NO_PROXY" ",ollama" "$(inspect 'cm("litellm-egress-env").get("NO_PROXY")')"
check "os-ui gets the local-model list" "ollama,vllm.models.svc" "$(inspect 'osui_env("LLM_LOCAL_MODELS")')"
check "gateway may reach the model namespace" '"kubernetes.io/metadata.name": "models"' "$(inspect 'np_json("litellm-egress")')"

echo "NEGATIVE TWIN — proxy off: no lock-down (the gateway must reach providers directly again)"
render --set llmProviders.viaEgressProxy=false
rc_is "renders" 0
check "gateway keeps the any-443 policy" "False" "$(inspect 'pol4_excludes_gw()')"
check "no litellm-egress policy" "None" "$(inspect 'np("litellm-egress")')"

echo "NEGATIVE TWIN — networkPolicies.defaultDeny=false renders no gateway policy"
render --set networkPolicies.defaultDeny=false
rc_is "renders" 0
check "no litellm-egress policy" "None" "$(inspect 'np("litellm-egress")')"

echo "LiteLLM rolls when a ConfigMap/Secret this chart renders for it changes (litellm-config-roll hook)"
render
rc_is "renders" 0
SUM0=$(inspect 'roll_sum()')
holds "the roll hook carries a sha256 checksum" grep -Eq "^[0-9a-f]{64}$" <<<"$SUM0"
check "it patches exactly the gateway Deployment, get+patch only" "True" "$(inspect 'roll_target()')"
CFG0=$(inspect 'gw_config_sum()')
render --set 'llmProviders.localModels={ollama}'
rc_is "renders" 0
SUM1=$(inspect 'roll_sum()')
check "changing llmProviders.localModels changes the checksum" "True" "$([ "$SUM0" != "$SUM1" ] && echo True || echo False)"
render --set 'llmProviders.noProxy={vllm}'
rc_is "renders" 0
check "changing llmProviders.noProxy changes the checksum" "True" "$([ "$SUM0" != "$(inspect 'roll_sum()')" ] && echo True || echo False)"
render --set litellm.proxy_config.router_settings.num_retries=7
rc_is "renders" 0
check "proxy_config is covered by the subchart's own checksum/config" "True" "$([ "$CFG0" != "$(inspect 'gw_config_sum()')" ] && echo True || echo False)"
echo "NEGATIVE TWIN — a value LiteLLM's env does not read leaves the checksum alone (no needless roll)"
render --set osUI.capacity.thresholds.memRequestsWarn=0.7
rc_is "renders" 0
check "unchanged checksum" "$SUM0" "$(inspect 'roll_sum()')"
echo "NEGATIVE TWIN — litellm.enabled=false renders no roll hook"
render --set litellm.enabled=false
rc_is "renders" 0
check "no roll job" "no roll job" "$(inspect 'roll_sum()')"

echo "LiteLLM MCP servers: every one is reachable through its ingress policy (sovereign_query was not)"
render
rc_is "renders" 0
check "no MCP entry the gateway cannot reach" "[]" "$(inspect 'mcp_unadmitted()')"
absent "query-tool is not registered in the gateway" "query-tool:8000/mcp" "$(inspect 'cm(next(n for (k, n) in by if k == "ConfigMap" and n.endswith("litellm-config")))["config.yaml"]')"
echo "NEGATIVE TWIN — re-registering query-tool is caught (its policy admits os-ui and os-ui-worker only)"
render --set litellm.proxy_config.mcp_servers.sovereign_query.url=http://query-tool:8000/mcp --set litellm.proxy_config.mcp_servers.sovereign_query.transport=http
rc_is "renders" 0
check "flagged" "sovereign_query->query-tool" "$(inspect 'mcp_unadmitted()')"

echo "osUI.llmChatTimeoutMs — the model-call timeout for slow (CPU) models, os-ui AND os-ui-worker"
render
rc_is "renders" 0
check "unset: no env (code defaults)" "None" "$(inspect 'osui_env("LLM_CHAT_TIMEOUT_MS")')"
render --set osUI.llmChatTimeoutMs=110000 --set osUI.worker.enabled=true
rc_is "renders" 0
check "os-ui gets it" "110000" "$(inspect 'osui_env("LLM_CHAT_TIMEOUT_MS")')"
check "os-ui-worker gets it" "110000" "$(inspect 'worker_env("LLM_CHAT_TIMEOUT_MS")')"
render --set osUI.llmChatTimeoutMs=600000 --set litellm.proxy_config.router_settings.timeout=900
rc_is "a long timeout renders once LiteLLM's router timeout is raised too" 0
check "… and is set" "600000" "$(inspect 'osui_env("LLM_CHAT_TIMEOUT_MS")')"
for bad in 0 -5 abc 1.5; do
  echo "NEGATIVE TWIN — osUI.llmChatTimeoutMs=$bad fails the render"
  render --set-string "osUI.llmChatTimeoutMs=$bad"
  rc_is "fails" 1
  check "says what is wrong" "osUI.llmChatTimeoutMs must be a whole number" "$out"
done
echo "NEGATIVE TWIN — a NUMERIC 0 (not just the string) fails too, never silently ignored"
render --set osUI.llmChatTimeoutMs=0
rc_is "fails" 1
echo "a YAML number of a million or more renders as digits, not 1e+06"
printf 'osUI:\n  llmChatTimeoutMs: 1000000\nlitellm:\n  proxy_config:\n    router_settings:\n      timeout: 1200\n' > "$TMPV"
render -f "$TMPV"
rc_is "renders" 0
check "1000000 numeric" "1000000" "$(inspect 'osui_env("LLM_CHAT_TIMEOUT_MS")')"
absent "never in exponent form" "e+" "$(inspect 'osui_env("LLM_CHAT_TIMEOUT_MS")')"
for big in 2147483648 99999999999999999999; do
  echo "NEGATIVE TWIN — $big is above Node's timer maximum: fails even with litellm disabled (string and number)"
  render --set-string "osUI.llmChatTimeoutMs=$big" --set litellm.enabled=false
  rc_is "fails (string)" 1
  check "names the cap" "at most 2147483647" "$out"
  printf 'osUI:\n  llmChatTimeoutMs: %s\nlitellm:\n  enabled: false\n' "$big" > "$TMPV"
  render -f "$TMPV"
  rc_is "fails (YAML number)" 1
  check "names the cap" "at most 2147483647" "$out"
done
echo "NEGATIVE TWIN — longer than LiteLLM's router timeout (120 s) fails the render, naming the value to raise"
render --set osUI.llmChatTimeoutMs=600000
rc_is "fails" 1
check "names the router timeout" "router_settings.timeout" "$out"

echo "Settings identity: OS_PROFILE from global.profile, OS_DOMAIN a display value, OS_TENANT not a value"
render
rc_is "renders" 0
check "OS_PROFILE is the chart's profile" "local" "$(inspect 'osui_env("OS_PROFILE")')"
check "OS_DOMAIN unset by default (code default)" "None" "$(inspect 'osui_env("OS_DOMAIN")')"
check "OS_TENANT never rendered" "None" "$(inspect 'osui_env("OS_TENANT")')"
render --set osUI.deploymentDomain=acme-pilot --set osUI.deploymentTenant=ignored
rc_is "renders" 0
check "OS_DOMAIN from osUI.deploymentDomain" "acme-pilot" "$(inspect 'osui_env("OS_DOMAIN")')"
check "NEGATIVE TWIN — no value sets OS_TENANT" "None" "$(inspect 'osui_env("OS_TENANT")')"
render -f values.stackit-managed.yaml
rc_is "renders" 0
check "OS_PROFILE follows the real profile (stackit)" "stackit" "$(inspect 'osui_env("OS_PROFILE")')"

finish llm-providers-chart
