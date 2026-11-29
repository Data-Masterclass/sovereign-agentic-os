#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Operator twin of the chart hook `polaris-catalog-recover` (incident 2026-11-29: installs that ran Polaris
#             in-memory start the relational-jdbc upgrade with an empty catalog; their tables are still in the bucket).
# USER STORY: As an operator I want to see, without changing anything, which Iceberg tables in the lakehouse bucket are
#             missing from the Polaris catalog and why each other dir is skipped — and, when I say so, register them.
# ARCHITECTURE:
#   - Runs the SAME script the hook runs (charts/sovereign-agentic-os/files/polaris/recover_catalog.py, from this
#     checkout) inside the running data-runner pod (`kubectl exec`), which already has boto3, the object-storage keys
#     and the network path to Polaris and the object store. No Job, Pod, ConfigMap or Secret is created.
#   - DRY RUN BY DEFAULT: only GET/LIST calls (and the OAuth token request). `--apply` registers. The hook's one-shot
#     marker is neither read nor written here: this is the path for every recovery after the switch release, and
#     `--written-before` may be any time — a one-time decision, never a value to leave in the chart.
#   - `--mark-done` touches only the hook's marker of the current catalog: it closes a stuck `pending` one (a switch
#     release whose stored plan cannot finish) by writing `done`. Without `--apply` it only previews; nothing else is
#     scanned or registered.
#   - The Polaris root credential is read from the `polaris.secretName` Secret (key POLARIS_BOOTSTRAP_CREDENTIALS) and
#     handed to the remote process on STDIN — never on a command line, never printed, never written to disk.
#   - Context discipline: `--context NAME` is required; the script refuses when it is missing, not in the kubeconfig,
#     or listed more than once (merged kubeconfigs), and pins `--context` on EVERY kubectl call.
#   Usage: scripts/ops/polaris-recover-catalog.sh --context <ctx> [--apply] [--written-before RFC3339] [--mark-done]
#          [--namespace agentic-os] [--catalog lakehouse] [--base-location s3://lakehouse/wh]
#          [--polaris-secret polaris-credentials]
#   Exit: 0 ok, 1 the recovery reported a failure, 2 refused (arguments / context / preconditions).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../../charts/sovereign-agentic-os/files/polaris/recover_catalog.py"
CTX="" APPLY=false MARK_DONE=false BEFORE="" NS=agentic-os CATALOG=lakehouse BASE=s3://lakehouse/wh SECRET=polaris-credentials
usage() { sed -n '/^#   Usage:/,/^#   Exit:/p' "$0" | sed 's/^# \{0,3\}//'; }
# A flag that takes a value refuses (exit 2, with the usage) when the value is missing or is another flag.
val() { if [ $# -lt 2 ] || [ -z "$2" ] || [ "${2#--}" != "$2" ]; then echo "REFUSED: $1 needs a value" >&2; usage >&2; exit 2; fi; }
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=true; shift; continue ;;
    --mark-done) MARK_DONE=true; shift; continue ;;
    -h|--help) usage; exit 0 ;;
    --context|--written-before|--namespace|--catalog|--base-location|--polaris-secret) val "$@" ;;
    *) echo "REFUSED: unknown argument $1" >&2; usage >&2; exit 2 ;;
  esac
  case "$1" in
    --context) CTX=$2 ;;
    --written-before) BEFORE=$2 ;;
    --namespace) NS=$2 ;;
    --catalog) CATALOG=$2 ;;
    --base-location) BASE=$2 ;;
    --polaris-secret) SECRET=$2 ;;
  esac
  shift 2
done
[ -n "$CTX" ] || { echo "REFUSED: --context is required (the current context is never used)." >&2; exit 2; }
n=$(kubectl config get-contexts -o name 2>/dev/null | grep -cxF -- "$CTX" || true)
[ "$n" = 1 ] || { echo "REFUSED: context '$CTX' is listed $n times in the kubeconfig (need exactly 1)." >&2; exit 2; }
[ -f "$SCRIPT" ] || { echo "REFUSED: $SCRIPT not found (run from a checkout)." >&2; exit 2; }
k() { kubectl --context "$CTX" -n "$NS" "$@"; }

server=$(kubectl config view -o jsonpath="{.clusters[?(@.name==\"$(kubectl config view -o jsonpath="{.contexts[?(@.name==\"$CTX\")].context.cluster}")\")].cluster.server}")
what=$([ "$MARK_DONE" = true ] && echo 'MARK-DONE ' || true)$([ "$APPLY" = true ] && echo APPLY || echo 'DRY RUN (pass --apply to write)')
echo "context: $CTX  api: ${server:-?}  namespace: $NS  mode: $what"
k get deploy data-runner >/dev/null || { echo "REFUSED: no Deployment/data-runner in $NS on $CTX." >&2; exit 2; }
endpoint=$(k get deploy data-runner -o jsonpath='{.spec.template.spec.containers[?(@.name=="data-runner")].env[?(@.name=="S3_ENDPOINT")].value}')
[ -n "$endpoint" ] || { echo "REFUSED: data-runner has no S3_ENDPOINT." >&2; exit 2; }
creds=$(k get secret "$SECRET" -o jsonpath='{.data.POLARIS_BOOTSTRAP_CREDENTIALS}' | base64 -d)
[ -n "$creds" ] || { echo "REFUSED: Secret $SECRET has no POLARIS_BOOTSTRAP_CREDENTIALS." >&2; exit 2; }

# Remote: first STDIN line = the credential, the rest = the script. The -c program is fixed text (no secret in argv).
remote='import os,sys
os.environ["BOOTSTRAP_CREDS"]=sys.stdin.readline().strip()
src=sys.stdin.read()
exec(compile(src,"recover_catalog.py","exec"),{"__name__":"__main__"})'
set +e
{ printf '%s\n' "$creds"; cat "$SCRIPT"; } | k exec -i deploy/data-runner -c data-runner -- env \
  RECOVER_CONTEXT=operator CATALOG="$CATALOG" BASE_LOCATION="$BASE" S3_ENDPOINT="$endpoint" POLARIS_CATALOG_API=http://polaris:8181 \
  RECOVER_DRY_RUN="$([ "$APPLY" = true ] && echo false || echo true)" RECOVER_WRITTEN_BEFORE="$BEFORE" RECOVER_MARK_DONE="$MARK_DONE" \
  python3 -c "$remote"
rc=$?
set -e
unset creds
exit $rc
