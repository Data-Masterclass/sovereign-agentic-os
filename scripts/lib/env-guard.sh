#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
# =============================================================================
# env-guard.sh — refuse a deploy whose kube context does not belong to its environment.
# =============================================================================
#   bash scripts/lib/env-guard.sh --env <env> --context <kube context>
#   bash scripts/lib/env-guard.sh --env <env> --print-default-context
#   bash scripts/lib/env-guard.sh --env <env> --print-kind          (prints dev or prod)
#
#   <env> is one of four environments on two targets (docs/ops/install-hetzner.md):
#     dev            STACKIT dev (SKE)          context DEV_KUBE_CONTEXT           default dmagosdev
#     prod           STACKIT prod (SKE)         context PROD_KUBE_CONTEXT          default dmagenticos
#     hetzner-dev    Hetzner Cloud (k3s)        context HETZNER_DEV_KUBE_CONTEXT   default hzagosdev
#     hetzner-prod   Hetzner dedicated (k3s)    context HETZNER_PROD_KUBE_CONTEXT  default hzagenticos
#   Its KIND (--print-kind) is what the deploy scripts branch on: dev and hetzner-dev are `dev`
#   (committed dev profile, no backup gate); prod and hetzner-prod are `prod` (values derived from
#   the live release, the backup gate, release.sh's CI + dev-green gates). Nothing can treat a
#   hetzner-prod cluster as dev: its marker says hetzner-prod, and every dev rule requires its own.
#
# THE ONE PLACE that maps an environment to a cluster. scripts/deploy.sh, scripts/release.sh,
# scripts/smoke-test.sh (through them), scripts/rollback.sh and scripts/dev/*.sh call it before
# they touch a cluster. Every kubectl/helm call after it passes `--context` explicitly; nothing
# here or there reads or changes the kubeconfig's current-context.
#
# Rules (any failure: exit 1, last line `ENV_GUARD_REFUSED: <reason>`):
#   1. --env is one of the four; --context is not empty; the four context names differ.
#   2. The context is not the context NAME of any other environment, and its API server is not the
#      API server of any other environment's context (when that context is in the kubeconfig).
#      The STACKIT pair keeps its messages: dev never on production's name or server, prod never on
#      dev's.
#   3. The marker ConfigMap kube-public/sovereign-os-environment, data.environment:
#        dev           MUST say dev           (scripts/dev/bootstrap-secrets.sh writes it)
#        prod          absent or prod         (STACKIT production has no marker yet; adding one is
#                                              documented in docs/ops/dev-environment.md and makes
#                                              rule 3 stricter, not looser)
#        hetzner-dev   MUST say hetzner-dev   (scripts/bootstrap/k3s-node.sh writes it)
#        hetzner-prod  MUST say hetzner-prod  (scripts/bootstrap/k3s-node.sh writes it)
#      So a Hetzner cluster never passes as STACKIT dev or prod, and a STACKIT cluster never as a
#      Hetzner one: a new cluster is marked by the bootstrap before anything is deployed to it.
# Success: exit 0, last line `ENV_GUARD_OK env=<env> context=<ctx>`.
#
# Reads only: `kubectl config view` (names and server URLs, never credentials) and one
# ConfigMap. Prints no secret.
set -euo pipefail

PROD_CTX=${PROD_KUBE_CONTEXT:-dmagenticos}
DEV_CTX=${DEV_KUBE_CONTEXT:-dmagosdev}
HZ_DEV_CTX=${HETZNER_DEV_KUBE_CONTEXT:-hzagosdev}
HZ_PROD_CTX=${HETZNER_PROD_KUBE_CONTEXT:-hzagenticos}
ALL_ENVS='dev prod hetzner-dev hetzner-prod'
MARKER_NS=kube-public
MARKER_NAME=sovereign-os-environment
ENV_NAME='' CTX='' PRINT_DEFAULT='' PRINT_KIND=''

refuse() { echo "ENV_GUARD_REFUSED: $*" >&2; echo "ENV_GUARD_REFUSED: $*"; exit 1; }
while [ $# -gt 0 ]; do
  case $1 in
    --env)                   ENV_NAME=${2:-}; shift ;;
    --context)               CTX=${2:-}; shift ;;
    --print-default-context) PRINT_DEFAULT=1 ;;
    --print-kind)            PRINT_KIND=1 ;;
    *) echo "env-guard.sh: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

ctx_of() {
  case $1 in
    dev) echo "$DEV_CTX" ;;
    prod) echo "$PROD_CTX" ;;
    hetzner-dev) echo "$HZ_DEV_CTX" ;;
    hetzner-prod) echo "$HZ_PROD_CTX" ;;
  esac
}
case $ENV_NAME in
  dev|hetzner-dev)   KIND=dev ;;
  prod|hetzner-prod) KIND=prod ;;
  *) refuse "--env must be dev, prod, hetzner-dev or hetzner-prod (got '${ENV_NAME}')" ;;
esac
if [ -n "$PRINT_KIND" ]; then echo "$KIND"; exit 0; fi
if [ -n "$PRINT_DEFAULT" ]; then ctx_of "$ENV_NAME"; exit 0; fi
[ -n "$CTX" ] || refuse "no kube context given for env $ENV_NAME (the shared current-context is never used)"

# A DEV_KUBE_CONTEXT set to the production name is caught by the name rules below; the default
# names themselves must differ.
[ "${PROD_KUBE_CONTEXT:-dmagenticos}" != "${DEV_KUBE_CONTEXT:-dmagosdev}" ] || [ "$ENV_NAME" = dev ] \
  || refuse "PROD_KUBE_CONTEXT and DEV_KUBE_CONTEXT are both '$PROD_CTX'"
for e in hetzner-dev hetzner-prod; do
  c=$(ctx_of "$e")
  for o in $ALL_ENVS; do
    [ "$o" != "$e" ] || continue
    [ "$(ctx_of "$o")" != "$c" ] || refuse "$e and $o share the context name '$c' (check the *_KUBE_CONTEXT variables)"
  done
done

# server_of <context> — the API server URL of a kubeconfig context, empty when unknown.
server_of() {
  local cluster
  cluster=$(kubectl config view -o jsonpath="{.contexts[?(@.name==\"$1\")].context.cluster}" 2>/dev/null || true)
  [ -n "$cluster" ] || return 0
  kubectl config view -o jsonpath="{.clusters[?(@.name==\"$cluster\")].cluster.server}" 2>/dev/null || true
}

marker_of() {
  kubectl --context "$1" -n "$MARKER_NS" get configmap "$MARKER_NAME" \
    -o jsonpath='{.data.environment}' 2>/dev/null || true
}

here=$(server_of "$CTX")
# Rule 2, the STACKIT pair (the messages operators know).
if [ "$ENV_NAME" = dev ]; then
  [ "$CTX" != "$PROD_CTX" ] || refuse "env dev with the production context '$CTX' — dev can never deploy to production"
  prod_server=$(server_of "$PROD_CTX")
  if [ -n "$here" ] && [ -n "$prod_server" ] && [ "$here" = "$prod_server" ]; then
    refuse "env dev: context '$CTX' points at the production API server"
  fi
elif [ "$ENV_NAME" = prod ]; then
  [ "$CTX" != "$DEV_CTX" ] || refuse "env prod with the dev context '$CTX'"
  dev_server=$(server_of "$DEV_CTX")
  if [ -n "$here" ] && [ -n "$dev_server" ] && [ "$here" = "$dev_server" ]; then
    refuse "env prod: context '$CTX' points at the dev API server"
  fi
fi
# Rule 2, every other pair.
for e in $ALL_ENVS; do
  [ "$e" != "$ENV_NAME" ] || continue
  c=$(ctx_of "$e")
  [ "$CTX" != "$c" ] || refuse "env $ENV_NAME with the $e context '$CTX'"
  s=$(server_of "$c")
  if [ -n "$here" ] && [ -n "$s" ] && [ "$here" = "$s" ]; then
    refuse "env $ENV_NAME: context '$CTX' points at the $e API server"
  fi
done

# Rule 3.
marker=$(marker_of "$CTX")
case $ENV_NAME in
  dev)
    [ "$marker" = dev ] || refuse "env dev: cluster of context '$CTX' has no ${MARKER_NS}/${MARKER_NAME} environment=dev marker (found '${marker:-none}'); run scripts/dev/bootstrap-secrets.sh on the dev cluster first" ;;
  prod)
    case $marker in
      ''|prod) ;;
      *) refuse "env prod: cluster of context '$CTX' is marked environment=$marker" ;;
    esac ;;
  *)
    [ "$marker" = "$ENV_NAME" ] || refuse "env $ENV_NAME: cluster of context '$CTX' has no ${MARKER_NS}/${MARKER_NAME} environment=$ENV_NAME marker (found '${marker:-none}'); scripts/bootstrap/k3s-node.sh writes it" ;;
esac
echo "ENV_GUARD_OK env=$ENV_NAME context=$CTX"
