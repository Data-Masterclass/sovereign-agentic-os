#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Runbook for the SeaweedFS DEV trial (MinIO -> SeaweedFS phase 2; spec
#             docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md §7 items 1-3 and 7).
# USER STORY: As the operator I want one command that runs the three proofs on dev (Polaris STS, Iceberg writes through
#             Trino and pyiceberg incl. multipart, volume growth + vacuum) and records the evidence, without touching
#             MinIO, the live catalog, or production.
# ARCHITECTURE:
#   - DEV ONLY: every kubectl and helm call is pinned to the dev context (`--context` / `--kube-context`, default
#     `dmagosdev`, DEV_CONTEXT to override), never the current context. It refuses `dmagenticos` (production) outright,
#     and refuses unless that context's API server is the dev cluster: its host carries the dev cluster's name as a
#     DNS label (DEV_API_HOST_LABEL, default `dmagosdev`, as STACKIT SKE names its API endpoints) or equals
#     DEV_API_SERVER when that is set; a host naming the production cluster always refuses.
#   - Preconditions it checks, read-only: the release has objectStorage.seaweedfs.enabled + trial.enabled (the
#     `seaweedfs` Deployment and the trial test hooks exist), and the `minio` Service still selects MinIO.
#   - Runs the chart's helm test hooks: `seaweedfs-trial` (conformance, Polaris STS, Trino, pyiceberg) and
#     `seaweedfs-trial-cleanup` (drop with purge, delete the trial catalog, empty the trial bucket).
#   - Measures SeaweedFS with its own operator shell inside the pod (`weed shell volume.list`, `du` of /data):
#     before, after the writes, after the deletes, and after an explicit `volume.vacuum` — the spec's "volume growth
#     and a vacuum run". Rehearses the Velero pre-backup command (fs.meta.save) once.
#   - Writes everything to a report file (first argument, default ./seaweedfs-trial-<UTC>.log). Prints no secret: the
#     test logs contain only EVIDENCE lines and check results.
#   Usage: scripts/ops/seaweedfs-trial.sh [report-file]      (KUBECONFIG must reach the dev cluster)
set -euo pipefail
NS=${NS:-agentic-os}
RELEASE=${RELEASE:-agentic-os}
DEV_CONTEXT=${DEV_CONTEXT:-dmagosdev}
REPORT=${1:-./seaweedfs-trial-$(date -u +%Y%m%dT%H%M%SZ).log}
PROD_CONTEXT=dmagenticos
ctx=$DEV_CONTEXT
[ "$ctx" != "$PROD_CONTEXT" ] || { echo "REFUSED: DEV_CONTEXT is the PRODUCTION context ($PROD_CONTEXT). The trial runs on dev only." >&2; exit 2; }
server=$(kubectl config view -o jsonpath="{.clusters[?(@.name==\"$(kubectl config view -o jsonpath="{.contexts[?(@.name==\"$ctx\")].context.cluster}")\")].cluster.server}")
[ -n "$server" ] || { echo "REFUSED: no context '$ctx' (or no API server for it) in the kubeconfig." >&2; exit 2; }
host=$(printf '%s' "$server" | sed -E 's#^[a-z]+://##; s#[:/].*$##')
case ".$host." in *".$PROD_CONTEXT."*) echo "REFUSED: context '$ctx' points at the production API server ($host)." >&2; exit 2 ;; esac
if [ -n "${DEV_API_SERVER:-}" ]; then
  [ "$server" = "$DEV_API_SERVER" ] || { echo "REFUSED: context '$ctx' API server is not DEV_API_SERVER." >&2; exit 2; }
else
  label=${DEV_API_HOST_LABEL:-dmagosdev}
  case ".$host." in *".$label."*) ;; *) echo "REFUSED: context '$ctx' API server host does not carry the dev cluster label '$label' (set DEV_API_SERVER to pin it exactly)." >&2; exit 2 ;; esac
fi
k() { kubectl --context "$ctx" -n "$NS" "$@"; }
h() { helm --kube-context "$ctx" "$@"; }
exec > >(tee -a "$REPORT") 2>&1
say() { printf '\n== %s (%s)\n' "$*" "$(date -u +%H:%M:%SZ)"; }

say "preconditions (read-only)"
k get deploy seaweedfs >/dev/null || { echo "no Deployment/seaweedfs: deploy with objectStorage.seaweedfs.enabled=true first"; exit 1; }
k rollout status deploy/seaweedfs --timeout=180s
sel=$(k get svc minio -o jsonpath='{.spec.selector.app\.kubernetes\.io/component}')
[ "$sel" = object-storage ] || { echo "the minio Service selects component=$sel, expected object-storage (MinIO): stop"; exit 1; }
echo "minio Service still selects MinIO (component=$sel); object-store selects $(k get svc object-store -o jsonpath='{.spec.selector.app\.kubernetes\.io/component}')"
k get pod -l app.kubernetes.io/component=seaweedfs -o jsonpath='{range .items[*]}{.metadata.name}{" restarts="}{.status.containerStatuses[0].restartCount}{" image="}{.status.containerStatuses[0].imageID}{"\n"}{end}'

measure() { # measure <label>
  say "volumes: $1"
  k exec deploy/seaweedfs -c seaweedfs -- sh -c '
    echo "data_kib=$(du -sk /data | cut -f1)"
    echo "volume.list" | weed shell -master=127.0.0.1:9333 2>/dev/null \
      | sed -n "s/.*volume Id:\([0-9]*\), Size:\([0-9]*\),.*Collection:\([^,]*\),.*FileCount:\([0-9]*\), DeleteCount:\([0-9]*\), DeletedByteCount:\([0-9]*\).*/volume=\1 collection=\3 size=\2 files=\4 deleted=\5 deleted_bytes=\6/p"
  '
  k top pod -l app.kubernetes.io/component=seaweedfs --containers 2>/dev/null || true
}

# proof <job> <timeout>: run one helm test Job and print its containers' logs (pass or fail). No `helm test --logs`:
# Helm 4 also asks for "pod logs" of the filtered seaweedfs-trial-scripts ConfigMap hook and fails after the tests passed.
proof() {
  local rc=0
  h test "$RELEASE" -n "$NS" --filter name=seaweedfs-trial-scripts,name="$1" --timeout "$2" || rc=$?
  k logs "job/$1" --all-containers --prefix --tail=-1 || echo "(no logs for job/$1)"
  [ "$rc" = 0 ] || { echo "helm test $1 failed (exit $rc)"; exit "$rc"; }
}

measure "before the trial"
say "proofs: helm test seaweedfs-trial (conformance, Polaris STS, Trino, pyiceberg)"
proof seaweedfs-trial 60m
measure "after the writes (growth)"
say "cleanup: helm test seaweedfs-trial-cleanup (drop with purge, delete the trial catalog, empty the bucket)"
proof seaweedfs-trial-cleanup 20m
measure "after the deletes (garbage, before vacuum)"
say "vacuum (weed shell volume.vacuum, threshold 0.01)"
k exec deploy/seaweedfs -c seaweedfs -- sh -c 'printf "lock\nvolume.vacuum -garbageThreshold 0.01\nunlock\n" | weed shell -master=127.0.0.1:9333'
measure "after the vacuum (reclaimed)"
say "Velero pre-backup hook rehearsal (fs.meta.save, the pod annotation's command)"
k exec deploy/seaweedfs -c seaweedfs -- sh -c 'mkdir -p /data/meta-backup && echo "fs.meta.save -o /data/meta-backup/filer.meta /" | weed shell -master=127.0.0.1:9333 -filer=127.0.0.1:8888 | tail -1 && ls -l /data/meta-backup/filer.meta'
say "SeaweedFS restarts / OOM during the trial"
k get pod -l app.kubernetes.io/component=seaweedfs -o jsonpath='{range .items[*]}{.metadata.name}{" restarts="}{.status.containerStatuses[0].restartCount}{" lastTermination="}{.status.containerStatuses[0].lastState.terminated.reason}{"\n"}{end}'
echo
echo "report: $REPORT"
